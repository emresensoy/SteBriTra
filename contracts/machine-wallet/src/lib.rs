#![no_std]
//! Machine wallet: holds the vending machine's USDC and pays only for orders signed by the card.
//!
//! - The card's SE050 signs `message` (layout: `docs/message-format.md`). The contract checks the
//!   P-256 signature over `SHA-256(message)`, the device id and a strictly increasing counter.
//! - The operator (server account) submits transactions and pays the network fees. It supplies the
//!   price and the escrow, but it cannot create, confirm or replay a card message, and every amount
//!   is bounded by the per-order and daily limits and the payee list.
//! - Each paid sale (a customer's USDC transfer of `sale_price`) is split by `split_sale`: fixed
//!   shares to the platform and to a gateway owner, the rest stays. The contract counts how much of
//!   its balance is not yet split (`unsplit`), so the operator can split only money that came in.
//! - A supplier with a registered card (its SE050 key, `set_supplier_device`) must accept each of its
//!   orders with a signed message (`accept_orders`) before the escrow can be released.
//! - Funds are locked in a Trustless Work single-release escrow whose approver, release signer and
//!   service provider are this contract and whose receiver is the splitter. The contract calls the
//!   escrow directly.

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token, vec, Address,
    Bytes, BytesN, Env, IntoVal, Map, String, Symbol, Vec,
};

mod message;
mod tw;

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    MalformedMessage = 1,
    WrongMessageType = 2,
    WrongDevice = 3,
    CounterNotIncreasing = 4,
    UnknownPayee = 5,
    AmountNotPositive = 6,
    PerOrderLimitExceeded = 7,
    DailyLimitExceeded = 8,
    EscrowMismatch = 9,
    OrderExists = 10,
    OrderNotFound = 11,
    WrongOrderStatus = 12,
    NotExpiredYet = 13,
    ProofNotSupported = 14,
    InvalidConfig = 15,
    NothingToSplit = 16,
    NotAcceptedBySupplier = 17,
    UnknownSupplierDevice = 18,
    WrongSupplier = 19,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Machine owner.
    pub admin: Address,
    /// Server account: submits transactions, pays fees, resolves escrow disputes.
    pub operator: Address,
    pub token: Address,
    pub splitter: Address,
    /// Trustless Work protocol fee receiver, passed to `release_funds`.
    pub tw_fee_address: Address,
    /// Expected escrow `platform_fee` in basis points.
    pub platform_fee_bps: u32,
    pub per_order_limit: i128,
    pub daily_limit: i128,
    /// Seconds after which an unconfirmed order may be expired.
    pub order_timeout: u64,
    /// Price of one sale; `split_sale` accounts for one sale of this amount.
    pub sale_price: i128,
    /// Receives `sale_platform_bps` of each sale.
    pub platform: Address,
    /// Receives the gateway share of a sale when no gateway owner is given.
    pub fund: Address,
    pub sale_platform_bps: u32,
    pub sale_gateway_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Device {
    /// SEC-1 uncompressed P-256 public key (65 bytes).
    pub public_key: BytesN<65>,
    pub device_id: u32,
    pub last_counter: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OrderStatus {
    Escrowed,
    Confirmed,
    Released,
    Expired,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub supplier_id: u32,
    pub payee: Address,
    pub amount: i128,
    pub escrow: Address,
    /// Signed item list: `n × (item_id, quantity)`.
    pub items: Bytes,
    pub created_at: u64,
    /// SHA-256 of the confirmation message that confirmed this order.
    pub confirmation: Option<BytesN<32>>,
    pub status: OrderStatus,
}

#[contracttype]
enum DataKey {
    Config,
    Device,
    Payee(u32),
    Order(u32),
    Spent(u64),
    /// Part of the balance that is not sale income waiting to be split (orders, deposits, kept shares).
    Book,
    /// Supplier card (by supplier id): its SE050 key, device id and last counter.
    SupplierDevice(u32),
    /// SHA-256 of the supplier card's message that accepted an order (by order reference).
    Accepted(u32),
}

#[contractevent(topics = ["order_placed"])]
pub struct OrderPlaced {
    #[topic]
    pub order_ref: u32,
    pub supplier_id: u32,
    pub payee: Address,
    pub amount: i128,
    pub escrow: Address,
    pub items: Bytes,
}

#[contractevent(topics = ["delivery_confirmed"])]
pub struct DeliveryConfirmed {
    pub order_refs: Vec<u32>,
    pub confirmation: BytesN<32>,
}

#[contractevent(topics = ["orders_accepted"])]
pub struct OrdersAccepted {
    #[topic]
    pub supplier_id: u32,
    pub order_refs: Vec<u32>,
    pub acceptance: BytesN<32>,
}

#[contractevent(topics = ["order_released"])]
pub struct OrderReleased {
    #[topic]
    pub order_ref: u32,
    pub received_by_splitter: i128,
}

#[contractevent(topics = ["sale_split"])]
pub struct SaleSplit {
    pub platform_share: i128,
    #[topic]
    pub gateway_owner: Address,
    pub gateway_share: i128,
    /// Sale income still waiting to be split.
    pub unsplit: i128,
}

#[contractevent(topics = ["order_expired"])]
pub struct OrderExpired {
    #[topic]
    pub order_ref: u32,
}

#[contractclient(name = "SplitterClient")]
pub trait SplitterInterface {
    fn distribute(
        env: Env,
        wallet: Address,
        order_ref: u32,
        amount: i128,
        supplier: Address,
        order_gateway: Option<Address>,
        accept_gateway: Option<Address>,
        confirm_gateway: Option<Address>,
    );
}

const DAY: u64 = 86_400;
const MILESTONE: u32 = 0;
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 500_000;

fn config(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn validate(cfg: &Config) -> Result<(), Error> {
    if cfg.per_order_limit <= 0
        || cfg.daily_limit < cfg.per_order_limit
        || cfg.platform_fee_bps > 10_000
        || cfg.sale_price <= 0
        || cfg.sale_platform_bps + cfg.sale_gateway_bps > 10_000
    {
        return Err(Error::InvalidConfig);
    }
    Ok(())
}

fn book(env: &Env) -> i128 {
    env.storage().instance().get(&DataKey::Book).unwrap_or(0)
}

fn set_book(env: &Env, value: i128) {
    env.storage().instance().set(&DataKey::Book, &value.max(0));
}

/// Money that left the wallet through the contract: it was not sale income waiting to be split
/// (if it was, the unsplit amount shrinks with the balance).
fn book_out(env: &Env, amount: i128) {
    set_book(env, book(env) - amount);
}

fn unsplit(env: &Env, cfg: &Config) -> i128 {
    let balance = token::TokenClient::new(env, &cfg.token).balance(&env.current_contract_address());
    (balance - book(env)).max(0)
}

fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn load_order(env: &Env, order_ref: u32) -> Result<Order, Error> {
    env.storage().persistent().get(&DataKey::Order(order_ref)).ok_or(Error::OrderNotFound)
}

fn save_order(env: &Env, order_ref: u32, order: &Order) {
    let key = DataKey::Order(order_ref);
    env.storage().persistent().set(&key, order);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Checks the card's signature, device id and counter, and consumes the counter.
fn verify_device_message(
    env: &Env,
    msg: &Bytes,
    signature: &BytesN<64>,
    kind: u8,
) -> Result<(message::Header, BytesN<32>), Error> {
    let mut device: Device = env.storage().instance().get(&DataKey::Device).unwrap();
    let r = verify_signed(env, &mut device, msg, signature, kind)?;
    env.storage().instance().set(&DataKey::Device, &device);
    Ok(r)
}

/// Checks a message signed by `device` (type, device id, increasing counter, P-256 signature) and
/// advances the device's counter. The caller stores the device.
fn verify_signed(
    env: &Env,
    device: &mut Device,
    msg: &Bytes,
    signature: &BytesN<64>,
    kind: u8,
) -> Result<(message::Header, BytesN<32>), Error> {
    let header = message::header(msg)?;
    if header.kind != kind {
        return Err(Error::WrongMessageType);
    }
    if header.device_id != device.device_id {
        return Err(Error::WrongDevice);
    }
    if header.counter <= device.last_counter {
        return Err(Error::CounterNotIncreasing);
    }
    let digest = env.crypto().sha256(msg);
    // Traps on an invalid or high-S signature.
    env.crypto().secp256r1_verify(&device.public_key, &digest, signature);
    device.last_counter = header.counter;
    Ok((header, digest.to_bytes()))
}

fn hex_string(env: &Env, bytes: &BytesN<32>) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = [0u8; 64];
    for (i, b) in bytes.to_array().iter().enumerate() {
        out[2 * i] = HEX[(b >> 4) as usize];
        out[2 * i + 1] = HEX[(b & 0x0f) as usize];
    }
    String::from_bytes(env, &out)
}

#[contract]
pub struct MachineWallet;

#[contractimpl]
impl MachineWallet {
    pub fn __constructor(
        env: Env,
        config: Config,
        device_public_key: BytesN<65>,
        device_id: u32,
        payees: Map<u32, Address>,
    ) -> Result<(), Error> {
        validate(&config)?;
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage()
            .instance()
            .set(&DataKey::Device, &Device { public_key: device_public_key, device_id, last_counter: 0 });
        for (supplier_id, payee) in payees.iter() {
            let key = DataKey::Payee(supplier_id);
            env.storage().persistent().set(&key, &payee);
            env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
        Ok(())
    }

    // ---------------------------------------------------------------- orders

    /// Accepts a card-signed order and locks `amount` in `escrow`. Returns the order reference
    /// (the message counter). `amount` is the server's price for the signed quantities.
    pub fn place_order(
        env: Env,
        message: Bytes,
        signature: BytesN<64>,
        amount: i128,
        escrow: Address,
    ) -> Result<u32, Error> {
        let cfg = config(&env);
        cfg.operator.require_auth();
        let (header, _) = verify_device_message(&env, &message, &signature, message::TYPE_ORDER)?;
        let body = message::order(&message)?;
        let payee: Address =
            env.storage().persistent().get(&DataKey::Payee(body.supplier_id)).ok_or(Error::UnknownPayee)?;

        if amount <= 0 {
            return Err(Error::AmountNotPositive);
        }
        if amount > cfg.per_order_limit {
            return Err(Error::PerOrderLimitExceeded);
        }
        let day = env.ledger().timestamp() / DAY;
        let spent: i128 = env.storage().temporary().get(&DataKey::Spent(day)).unwrap_or(0);
        if spent + amount > cfg.daily_limit {
            return Err(Error::DailyLimitExceeded);
        }
        if env.storage().persistent().has(&DataKey::Order(header.counter)) {
            return Err(Error::OrderExists);
        }

        // The escrow must pay out only through this contract and only to the splitter.
        let me = env.current_contract_address();
        let esc = tw::Client::new(&env, &escrow);
        let e = esc.get_escrow();
        let tok = token::TokenClient::new(&env, &cfg.token);
        let ok = e.roles.approver == me
            && e.roles.release_signer == me
            && e.roles.service_provider == me
            && e.roles.receiver == cfg.splitter
            && e.roles.dispute_resolver == cfg.operator
            && e.amount == amount
            && e.trustline.address == cfg.token
            && e.platform_fee == cfg.platform_fee_bps
            && !e.flags.disputed
            && !e.flags.released
            && !e.flags.resolved
            && e.milestones.len() == 1
            && !e.milestones.get_unchecked(0).approved
            && tok.balance(&escrow) == 0;
        if !ok {
            return Err(Error::EscrowMismatch);
        }

        // fund_escrow calls token.transfer(me, escrow, amount); authorise that nested call.
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: cfg.token.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args: (me.clone(), escrow.clone(), amount).into_val(&env),
                },
                sub_invocations: vec![&env],
            }),
        ]);
        esc.fund_escrow(&me, &e, &amount);
        book_out(&env, amount);

        let spent_key = DataKey::Spent(day);
        env.storage().temporary().set(&spent_key, &(spent + amount));
        env.storage().temporary().extend_ttl(&spent_key, 20_000, 20_000);
        let order = Order {
            supplier_id: body.supplier_id,
            payee: payee.clone(),
            amount,
            escrow: escrow.clone(),
            items: body.items.clone(),
            created_at: env.ledger().timestamp(),
            confirmation: None,
            status: OrderStatus::Escrowed,
        };
        save_order(&env, header.counter, &order);
        bump_instance(&env);
        OrderPlaced { order_ref: header.counter, supplier_id: body.supplier_id, payee, amount, escrow, items: body.items }
            .publish(&env);
        Ok(header.counter)
    }

    /// Records a card-signed delivery confirmation for one or more open orders.
    /// Anyone may submit it; only the card can produce it. `proof` is reserved for a delivery
    /// proof (for example an NFC authenticity tag) and must be `None` in this version.
    pub fn confirm_delivery(
        env: Env,
        message: Bytes,
        signature: BytesN<64>,
        proof: Option<Bytes>,
    ) -> Result<Vec<u32>, Error> {
        if proof.is_some() {
            return Err(Error::ProofNotSupported);
        }
        let (_, digest) = verify_device_message(&env, &message, &signature, message::TYPE_CONFIRM)?;
        let refs = message::confirmation(&env, &message)?;
        for order_ref in refs.iter() {
            let mut order = load_order(&env, order_ref)?;
            if order.status != OrderStatus::Escrowed {
                return Err(Error::WrongOrderStatus);
            }
            order.status = OrderStatus::Confirmed;
            order.confirmation = Some(digest.clone());
            save_order(&env, order_ref, &order);
        }
        bump_instance(&env);
        DeliveryConfirmed { order_refs: refs.clone(), confirmation: digest }.publish(&env);
        Ok(refs)
    }

    /// Records a supplier card's signed acceptance of one or more of its orders (escrowed or
    /// confirmed). Anyone may submit it; only the supplier card can produce it. Already accepted
    /// orders stay as they are.
    pub fn accept_orders(env: Env, message: Bytes, signature: BytesN<64>) -> Result<Vec<u32>, Error> {
        let (supplier_id, refs) = message::acceptance(&env, &message)?;
        let key = DataKey::SupplierDevice(supplier_id);
        let mut device: Device = env.storage().persistent().get(&key).ok_or(Error::UnknownSupplierDevice)?;
        let (_, digest) = verify_signed(&env, &mut device, &message, &signature, message::TYPE_ACCEPT)?;
        env.storage().persistent().set(&key, &device);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        for order_ref in refs.iter() {
            let order = load_order(&env, order_ref)?;
            if order.supplier_id != supplier_id {
                return Err(Error::WrongSupplier);
            }
            if order.status != OrderStatus::Escrowed && order.status != OrderStatus::Confirmed {
                return Err(Error::WrongOrderStatus);
            }
            let akey = DataKey::Accepted(order_ref);
            if !env.storage().persistent().has(&akey) {
                env.storage().persistent().set(&akey, &digest);
                env.storage().persistent().extend_ttl(&akey, TTL_THRESHOLD, TTL_EXTEND_TO);
            }
        }
        bump_instance(&env);
        OrdersAccepted { supplier_id, order_refs: refs.clone(), acceptance: digest }.publish(&env);
        Ok(refs)
    }

    /// Releases a confirmed order's escrow to the splitter and has it pay the supplier and the
    /// gateways. Gateways are the owners of the gateways that carried the order, the supplier's
    /// acceptance and the confirmation packets (`None` = not registered). Returns the amount the
    /// splitter received.
    pub fn release(
        env: Env,
        order_ref: u32,
        order_gateway: Option<Address>,
        accept_gateway: Option<Address>,
        confirm_gateway: Option<Address>,
    ) -> Result<i128, Error> {
        let cfg = config(&env);
        cfg.operator.require_auth();
        let mut order = load_order(&env, order_ref)?;
        if order.status != OrderStatus::Confirmed {
            return Err(Error::WrongOrderStatus);
        }
        // A supplier with a registered card must have accepted the order.
        if env.storage().persistent().has(&DataKey::SupplierDevice(order.supplier_id))
            && !env.storage().persistent().has(&DataKey::Accepted(order_ref))
        {
            return Err(Error::NotAcceptedBySupplier);
        }
        let me = env.current_contract_address();
        let esc = tw::Client::new(&env, &order.escrow);
        let evidence = hex_string(&env, order.confirmation.as_ref().unwrap());
        esc.change_milestone_status(&MILESTONE, &String::from_str(&env, "delivered"), &Some(evidence), &me);
        esc.approve_milestone(&MILESTONE, &me);

        let tok = token::TokenClient::new(&env, &cfg.token);
        let before = tok.balance(&cfg.splitter);
        esc.release_funds(&me, &cfg.tw_fee_address);
        let received = tok.balance(&cfg.splitter) - before;

        SplitterClient::new(&env, &cfg.splitter).distribute(
            &me,
            &order_ref,
            &received,
            &order.payee,
            &order_gateway,
            &accept_gateway,
            &confirm_gateway,
        );
        order.status = OrderStatus::Released;
        save_order(&env, order_ref, &order);
        bump_instance(&env);
        OrderReleased { order_ref, received_by_splitter: received }.publish(&env);
        Ok(received)
    }

    /// Opens a dispute on an order that was not confirmed in time. The dispute resolver (operator)
    /// then returns the funds to this wallet through the escrow. Anyone may call it.
    pub fn expire(env: Env, order_ref: u32) -> Result<(), Error> {
        let cfg = config(&env);
        let mut order = load_order(&env, order_ref)?;
        if order.status != OrderStatus::Escrowed {
            return Err(Error::WrongOrderStatus);
        }
        if env.ledger().timestamp() < order.created_at + cfg.order_timeout {
            return Err(Error::NotExpiredYet);
        }
        tw::Client::new(&env, &order.escrow).dispute_escrow(&env.current_contract_address());
        // The dispute resolver returns the amount to this wallet: it is not sale income.
        set_book(&env, book(&env) + order.amount);
        order.status = OrderStatus::Expired;
        save_order(&env, order_ref, &order);
        OrderExpired { order_ref }.publish(&env);
        Ok(())
    }

    // ---------------------------------------------------------------- sales

    /// Splits one paid sale: `sale_platform_bps` of `sale_price` to the platform and
    /// `sale_gateway_bps` to `gateway_owner` (the fund when `None`); the rest stays. Only the operator
    /// may call it, and only while at least one sale price of incoming money is not yet split.
    pub fn split_sale(env: Env, gateway_owner: Option<Address>) -> Result<i128, Error> {
        let cfg = config(&env);
        cfg.operator.require_auth();
        if unsplit(&env, &cfg) < cfg.sale_price {
            return Err(Error::NothingToSplit);
        }
        let platform_share = cfg.sale_price * cfg.sale_platform_bps as i128 / 10_000;
        let gateway_share = cfg.sale_price * cfg.sale_gateway_bps as i128 / 10_000;
        let gateway_owner = gateway_owner.unwrap_or(cfg.fund.clone());
        let me = env.current_contract_address();
        let tok = token::TokenClient::new(&env, &cfg.token);
        if platform_share > 0 {
            tok.transfer(&me, &cfg.platform, &platform_share);
        }
        if gateway_share > 0 {
            tok.transfer(&me, &gateway_owner, &gateway_share);
        }
        // The rest of the sale stays and is no longer waiting to be split.
        set_book(&env, book(&env) + cfg.sale_price - platform_share - gateway_share);
        bump_instance(&env);
        let left = unsplit(&env, &cfg);
        SaleSplit { platform_share, gateway_owner, gateway_share, unsplit: left }.publish(&env);
        Ok(left)
    }

    // ---------------------------------------------------------------- owner

    /// Marks `amount` of the unsplit balance as a deposit (for example the owner's top-up), not a sale.
    pub fn record_deposit(env: Env, amount: i128) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.admin.require_auth();
        if amount <= 0 || amount > unsplit(&env, &cfg) {
            return Err(Error::AmountNotPositive);
        }
        set_book(&env, book(&env) + amount);
        Ok(())
    }

    /// Replaces the contract code; the address, balance and storage stay.
    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        config(&env).admin.require_auth();
        env.deployer().update_current_contract_wasm(wasm_hash);
    }

    pub fn update_config(env: Env, new_config: Config) -> Result<(), Error> {
        config(&env).admin.require_auth();
        validate(&new_config)?;
        env.storage().instance().set(&DataKey::Config, &new_config);
        bump_instance(&env);
        Ok(())
    }

    /// Replaces the card key, for example after a card swap. The counter starts again at 0.
    pub fn set_device(env: Env, public_key: BytesN<65>, device_id: u32) {
        config(&env).admin.require_auth();
        env.storage().instance().set(&DataKey::Device, &Device { public_key, device_id, last_counter: 0 });
        bump_instance(&env);
    }

    /// Adds, replaces (`Some`) or removes (`None`) the payee of a supplier id.
    /// Registers a supplier card's SE050 key (`None` removes it: that supplier's orders no longer
    /// need its acceptance). A new key starts at counter 0.
    pub fn set_supplier_device(env: Env, supplier_id: u32, public_key: Option<BytesN<65>>, device_id: u32) {
        config(&env).admin.require_auth();
        let key = DataKey::SupplierDevice(supplier_id);
        match public_key {
            Some(public_key) => {
                env.storage().persistent().set(&key, &Device { public_key, device_id, last_counter: 0 });
                env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            }
            None => env.storage().persistent().remove(&key),
        }
    }

    pub fn set_payee(env: Env, supplier_id: u32, payee: Option<Address>) {
        config(&env).admin.require_auth();
        let key = DataKey::Payee(supplier_id);
        match payee {
            Some(p) => {
                env.storage().persistent().set(&key, &p);
                env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            }
            None => env.storage().persistent().remove(&key),
        }
    }

    pub fn withdraw(env: Env, to: Address, amount: i128) {
        let cfg = config(&env);
        cfg.admin.require_auth();
        token::TokenClient::new(&env, &cfg.token).transfer(&env.current_contract_address(), &to, &amount);
        book_out(&env, amount);
    }

    // ---------------------------------------------------------------- views

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    pub fn device(env: Env) -> Device {
        env.storage().instance().get(&DataKey::Device).unwrap()
    }

    pub fn payee(env: Env, supplier_id: u32) -> Option<Address> {
        env.storage().persistent().get(&DataKey::Payee(supplier_id))
    }

    pub fn order(env: Env, order_ref: u32) -> Option<Order> {
        env.storage().persistent().get(&DataKey::Order(order_ref))
    }

    pub fn supplier_device(env: Env, supplier_id: u32) -> Option<Device> {
        env.storage().persistent().get(&DataKey::SupplierDevice(supplier_id))
    }

    /// Hash of the supplier card's acceptance of an order, if accepted.
    pub fn accepted(env: Env, order_ref: u32) -> Option<BytesN<32>> {
        env.storage().persistent().get(&DataKey::Accepted(order_ref))
    }

    /// Sale income not yet split.
    pub fn unsplit(env: Env) -> i128 {
        unsplit(&env, &config(&env))
    }

    pub fn spent_today(env: Env) -> i128 {
        env.storage().temporary().get(&DataKey::Spent(env.ledger().timestamp() / DAY)).unwrap_or(0)
    }
}
