#![no_std]
//! Splitter: distributes the funds that an escrow released to this contract.
//!
//! Shares are basis points that sum to 10000. Three gateway shares pay the gateways that carried an
//! order's three signed packets: the machine's order, the supplier card's acceptance and the
//! machine's delivery confirmation. When the platform share is already taken by the escrow
//! (Trustless Work `platformFee`), the splitter divides the amount between the remaining four
//! shares in their ratio. A gateway share whose transfer fails, or whose gateway is not
//! registered, goes to the fund account. A failed supplier transfer aborts the whole call.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token, Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    SharesMustSumTo10000 = 1,
    WalletNotAllowed = 2,
    AmountNotPositive = 3,
    InsufficientBalance = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Shares {
    pub supplier: u32,
    pub order_gateway: u32,
    /// The gateway that carried the supplier card's acceptance.
    pub accept_gateway: u32,
    pub confirm_gateway: u32,
    pub platform: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub token: Address,
    /// Receives gateway shares that cannot be paid.
    pub fund: Address,
    pub platform: Address,
    pub shares: Shares,
    /// True when the escrow already paid the platform share; the splitter then skips it.
    pub platform_in_escrow: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub to: Address,
    pub amount: i128,
}

#[contracttype]
enum DataKey {
    Config,
    Wallet(Address),
}

#[contractevent(topics = ["distributed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Distributed {
    #[topic]
    pub wallet: Address,
    #[topic]
    pub order_ref: u32,
    pub amount: i128,
    pub supplier: Payment,
    pub order_gateway: Payment,
    pub accept_gateway: Payment,
    pub confirm_gateway: Payment,
    pub platform: i128,
    /// Gateway shares redirected to the fund account (unregistered gateway or failed transfer).
    pub to_fund: i128,
}

const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 500_000;

fn validate(env: &Env, cfg: &Config) {
    let s = &cfg.shares;
    let sum = s.supplier as u64 + s.order_gateway as u64 + s.accept_gateway as u64 + s.confirm_gateway as u64 + s.platform as u64;
    if sum != 10_000 {
        panic_with_error!(env, Error::SharesMustSumTo10000);
    }
}

fn config(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

#[contract]
pub struct Splitter;

#[contractimpl]
impl Splitter {
    pub fn __constructor(env: Env, config: Config) {
        validate(&env, &config);
        env.storage().instance().set(&DataKey::Config, &config);
    }

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    pub fn update_config(env: Env, new_config: Config) {
        config(&env).admin.require_auth();
        validate(&env, &new_config);
        env.storage().instance().set(&DataKey::Config, &new_config);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Allows or disallows a machine wallet contract to call `distribute`.
    pub fn set_wallet(env: Env, wallet: Address, allowed: bool) {
        config(&env).admin.require_auth();
        let key = DataKey::Wallet(wallet);
        if allowed {
            env.storage().persistent().set(&key, &true);
            env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        } else {
            env.storage().persistent().remove(&key);
        }
    }

    pub fn is_wallet(env: Env, wallet: Address) -> bool {
        env.storage().persistent().has(&DataKey::Wallet(wallet))
    }

    /// Splits `amount` of this contract's token balance. Called by an allowed wallet right after
    /// an escrow released `amount` to this contract. A gateway of `None` means "not registered".
    pub fn distribute(
        env: Env,
        wallet: Address,
        order_ref: u32,
        amount: i128,
        supplier: Address,
        order_gateway: Option<Address>,
        accept_gateway: Option<Address>,
        confirm_gateway: Option<Address>,
    ) {
        wallet.require_auth();
        let wallet_key = DataKey::Wallet(wallet.clone());
        if !env.storage().persistent().has(&wallet_key) {
            panic_with_error!(&env, Error::WalletNotAllowed);
        }
        env.storage().persistent().extend_ttl(&wallet_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        if amount <= 0 {
            panic_with_error!(&env, Error::AmountNotPositive);
        }
        let cfg = config(&env);
        let tok = token::TokenClient::new(&env, &cfg.token);
        let me = env.current_contract_address();
        if tok.balance(&me) < amount {
            panic_with_error!(&env, Error::InsufficientBalance);
        }

        let s = &cfg.shares;
        let platform_weight = if cfg.platform_in_escrow { 0 } else { s.platform };
        let total = (s.supplier + s.order_gateway + s.accept_gateway + s.confirm_gateway + platform_weight) as i128;
        let order_gw_amount = amount * s.order_gateway as i128 / total;
        let accept_gw_amount = amount * s.accept_gateway as i128 / total;
        let confirm_gw_amount = amount * s.confirm_gateway as i128 / total;
        let platform_amount = amount * platform_weight as i128 / total;
        // Rounding remainder goes to the supplier.
        let supplier_amount = amount - order_gw_amount - accept_gw_amount - confirm_gw_amount - platform_amount;

        tok.transfer(&me, &supplier, &supplier_amount);
        if platform_amount > 0 {
            tok.transfer(&me, &cfg.platform, &platform_amount);
        }

        // One transfer per gateway: a gateway that carried several of the packets gets its shares together.
        let shares = [
            (order_gateway.unwrap_or(cfg.fund.clone()), order_gw_amount),
            (accept_gateway.unwrap_or(cfg.fund.clone()), accept_gw_amount),
            (confirm_gateway.unwrap_or(cfg.fund.clone()), confirm_gw_amount),
        ];
        let mut to_fund: i128 = 0;
        let mut paid_to = [cfg.fund.clone(), cfg.fund.clone(), cfg.fund.clone()];
        for i in 0..shares.len() {
            if (0..i).any(|j| shares[j].0 == shares[i].0) {
                continue; // paid together with an earlier share
            }
            let sum: i128 = shares.iter().filter(|(a, _)| *a == shares[i].0).map(|(_, v)| *v).sum();
            let credited = pay_gateway(&tok, &me, &shares[i].0, sum, &cfg.fund, &mut to_fund);
            for j in i..shares.len() {
                if shares[j].0 == shares[i].0 {
                    paid_to[j] = credited.clone();
                }
            }
        }
        if to_fund > 0 {
            tok.transfer(&me, &cfg.fund, &to_fund);
        }
        let [order_paid, accept_paid, confirm_paid] = paid_to;

        let event = Distributed {
            wallet,
            order_ref,
            amount,
            supplier: Payment { to: supplier, amount: supplier_amount },
            order_gateway: Payment { to: order_paid, amount: order_gw_amount },
            accept_gateway: Payment { to: accept_paid, amount: accept_gw_amount },
            confirm_gateway: Payment { to: confirm_paid, amount: confirm_gw_amount },
            platform: platform_amount,
            to_fund,
        };
        event.publish(&env);
    }
}

/// Pays a gateway share. Returns the address that is credited. A share for the fund itself, or
/// a share whose transfer fails, is added to `to_fund` and paid in one transfer afterwards.
fn pay_gateway(
    tok: &token::TokenClient,
    from: &Address,
    to: &Address,
    amount: i128,
    fund: &Address,
    to_fund: &mut i128,
) -> Address {
    if amount <= 0 {
        return to.clone();
    }
    if to == fund {
        *to_fund += amount;
        return fund.clone();
    }
    match tok.try_transfer(from, to, &amount) {
        Ok(Ok(())) => to.clone(),
        _ => {
            *to_fund += amount;
            fund.clone()
        }
    }
}

#[cfg(test)]
mod test;
