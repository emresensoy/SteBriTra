//! Unit tests. The Trustless Work escrow is replaced by `MockEscrow`, a test double with the same
//! interface, role checks and fee behaviour (platform fee + 0.3 % protocol fee). The real escrow
//! was exercised on testnet; see `docs/verification-log.md`.

extern crate std;

use super::*;
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Env, IntoVal,
};
use splitter::{Config as SplitterConfig, Shares, Splitter, SplitterClient as SplitterTestClient};

// ------------------------------------------------------------------ mock escrow

#[contracttype]
enum MockKey {
    Escrow,
}

#[contract]
pub struct MockEscrow;

#[contractimpl]
impl MockEscrow {
    pub fn init(env: Env, escrow: tw::Escrow) {
        env.storage().instance().set(&MockKey::Escrow, &escrow);
    }
    pub fn get_escrow(env: Env) -> tw::Escrow {
        env.storage().instance().get(&MockKey::Escrow).unwrap()
    }
    pub fn fund_escrow(env: Env, signer: Address, expected_escrow: tw::Escrow, amount: i128) {
        signer.require_auth();
        let e = Self::get_escrow(env.clone());
        assert_eq!(e, expected_escrow);
        token::TokenClient::new(&env, &e.trustline.address).transfer(&signer, env.current_contract_address(), &amount);
    }
    pub fn change_milestone_status(
        env: Env,
        milestone_index: u32,
        new_status: String,
        new_evidence: Option<String>,
        service_provider: Address,
    ) {
        service_provider.require_auth();
        let mut e = Self::get_escrow(env.clone());
        assert_eq!(e.roles.service_provider, service_provider);
        let mut m = e.milestones.get(milestone_index).unwrap();
        m.status = new_status;
        m.evidence = new_evidence.unwrap_or(String::from_str(&env, ""));
        e.milestones.set(milestone_index, m);
        Self::init(env, e);
    }
    pub fn approve_milestone(env: Env, milestone_index: u32, approver: Address) {
        approver.require_auth();
        let mut e = Self::get_escrow(env.clone());
        assert_eq!(e.roles.approver, approver);
        let mut m = e.milestones.get(milestone_index).unwrap();
        m.approved = true;
        e.milestones.set(milestone_index, m);
        Self::init(env, e);
    }
    pub fn release_funds(env: Env, release_signer: Address, trustless_work_address: Address) {
        release_signer.require_auth();
        let mut e = Self::get_escrow(env.clone());
        assert_eq!(e.roles.release_signer, release_signer);
        assert!(e.milestones.iter().all(|m| m.approved) && !e.flags.released);
        let tok = token::TokenClient::new(&env, &e.trustline.address);
        let me = env.current_contract_address();
        let bal = tok.balance(&me);
        let tw_fee = bal * 30 / 10_000;
        let platform_fee = bal * e.platform_fee as i128 / 10_000;
        tok.transfer(&me, &trustless_work_address, &tw_fee);
        tok.transfer(&me, &e.roles.platform, &platform_fee);
        tok.transfer(&me, &e.roles.receiver, &(bal - tw_fee - platform_fee));
        e.flags.released = true;
        Self::init(env, e);
    }
    pub fn dispute_escrow(env: Env, signer: Address) {
        signer.require_auth();
        let mut e = Self::get_escrow(env.clone());
        e.flags.disputed = true;
        Self::init(env, e);
    }
}

// ------------------------------------------------------------------ helpers

const USDC: i128 = 10_000_000; // 7 decimals
const DEVICE_ID: u32 = 0xA0;
const COFFEE: u32 = 1;
const SERVICE: u32 = 2;

struct Card {
    key: SigningKey,
    device_id: u32,
    counter: u32,
}

impl Card {
    fn new() -> Self {
        Card { key: SigningKey::from_slice(&[7u8; 32]).unwrap(), device_id: DEVICE_ID, counter: 0 }
    }
    /// The coffee supplier's card (Card B).
    fn supplier() -> Self {
        Card { key: SigningKey::from_slice(&[9u8; 32]).unwrap(), device_id: 0xB0, counter: 0 }
    }
    fn public_key(&self, env: &Env) -> BytesN<65> {
        let p = self.key.verifying_key().to_encoded_point(false);
        BytesN::from_array(env, p.as_bytes().try_into().unwrap())
    }
    fn header(&mut self, kind: u8) -> std::vec::Vec<u8> {
        self.counter += 1;
        let mut m = std::vec![1u8, kind];
        m.extend_from_slice(&self.device_id.to_be_bytes());
        m.extend_from_slice(&self.counter.to_be_bytes());
        m
    }
    fn order(&mut self, supplier_id: u8, items: &[(u8, u8)]) -> std::vec::Vec<u8> {
        let mut m = self.header(0x01);
        m.push(supplier_id);
        m.push(items.len() as u8);
        for (i, q) in items {
            m.push(*i);
            m.push(*q);
        }
        m
    }
    fn confirm(&mut self, refs: &[u32]) -> std::vec::Vec<u8> {
        let mut m = self.header(0x02);
        m.push(refs.len() as u8);
        for r in refs {
            m.extend_from_slice(&r.to_be_bytes());
        }
        m
    }
    fn accept(&mut self, supplier_id: u8, refs: &[u32]) -> std::vec::Vec<u8> {
        let mut m = self.header(0x03);
        m.push(supplier_id);
        m.push(refs.len() as u8);
        for r in refs {
            m.extend_from_slice(&r.to_be_bytes());
        }
        m
    }
    /// Low-S signature, as the firmware sends it.
    fn sign(&self, msg: &[u8]) -> Signature {
        let digest = Sha256::digest(msg);
        let sig: Signature = self.key.sign_prehash(&digest).unwrap();
        sig.normalize_s().unwrap_or(sig)
    }
}

fn sig_bytes(env: &Env, sig: &Signature) -> BytesN<64> {
    BytesN::from_array(env, &sig.to_bytes().into())
}

fn high_s(sig: &Signature) -> Signature {
    let (r, s) = sig.split_scalars();
    Signature::from_scalars(r, -s).unwrap()
}

struct Setup<'a> {
    env: Env,
    wallet: MachineWalletClient<'a>,
    token: TokenClient<'a>,
    splitter: Address,
    operator: Address,
    platform: Address,
    fund: Address,
    tw_fee: Address,
    coffee_supplier: Address,
    service_provider: Address,
    card: Card,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_765_000_000);
    let admin = Address::generate(&env);
    let operator = Address::generate(&env);
    let platform = Address::generate(&env);
    let fund = Address::generate(&env);
    let tw_fee = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(admin.clone());
    let token = TokenClient::new(&env, &asset.address());

    let splitter = env.register(
        Splitter,
        (SplitterConfig {
            admin: admin.clone(),
            token: asset.address(),
            fund: fund.clone(),
            platform: platform.clone(),
            shares: Shares { supplier: 9400, order_gateway: 100, accept_gateway: 100, confirm_gateway: 100, platform: 300 },
            platform_in_escrow: true,
        },),
    );

    let card = Card::new();
    let coffee_supplier = Address::generate(&env);
    let service_provider = Address::generate(&env);
    let mut payees = Map::new(&env);
    payees.set(COFFEE, coffee_supplier.clone());
    payees.set(SERVICE, service_provider.clone());
    let cfg = Config {
        admin,
        operator: operator.clone(),
        token: asset.address(),
        splitter: splitter.clone(),
        tw_fee_address: tw_fee.clone(),
        platform_fee_bps: 300,
        per_order_limit: 5 * USDC,
        daily_limit: 50 * USDC,
        order_timeout: 7 * 86_400,
        sale_price: 2 * USDC,
        platform: platform.clone(),
        fund: fund.clone(),
        sale_platform_bps: 300,
        sale_gateway_bps: 200,
    };
    let wallet_id = env.register(MachineWallet, (cfg, card.public_key(&env), DEVICE_ID, payees));
    SplitterTestClient::new(&env, &splitter).set_wallet(&wallet_id, &true);
    StellarAssetClient::new(&env, &asset.address()).mint(&wallet_id, &(100 * USDC));
    let wallet = MachineWalletClient::new(&env, &wallet_id);
    wallet.record_deposit(&(100 * USDC)); // the owner's top-up is not sale income

    Setup {
        wallet,
        token,
        splitter,
        operator,
        platform,
        fund,
        tw_fee,
        coffee_supplier,
        service_provider,
        card,
        env,
    }
}

/// Deploys a mock escrow as the server would: wallet as approver, release signer and service
/// provider; splitter as receiver; operator as dispute resolver.
fn escrow(s: &Setup, amount: i128) -> Address {
    let env = &s.env;
    let id = env.register(MockEscrow, ());
    let me = s.wallet.address.clone();
    let e = tw::Escrow {
        amount,
        description: String::from_str(env, "order"),
        engagement_id: String::from_str(env, "stb"),
        flags: tw::Flags { disputed: false, released: false, resolved: false },
        milestones: vec![
            env,
            tw::Milestone {
                approved: false,
                description: String::from_str(env, "deliver"),
                evidence: String::from_str(env, ""),
                status: String::from_str(env, "pending"),
            },
        ],
        platform_fee: 300,
        receiver_memo: 0,
        roles: tw::Roles {
            approver: me.clone(),
            dispute_resolver: s.operator.clone(),
            platform: s.platform.clone(),
            receiver: s.splitter.clone(),
            release_signer: me.clone(),
            service_provider: me,
        },
        title: String::from_str(env, "order"),
        trustline: tw::Trustline { address: s.token.address.clone() },
    };
    MockEscrowClient::new(env, &id).init(&e);
    id
}

fn place(s: &mut Setup, supplier: u8, items: &[(u8, u8)], amount: i128) -> (u32, Address) {
    let msg = s.card.order(supplier, items);
    let sig = s.card.sign(&msg);
    let esc = escrow(s, amount);
    let r = s.wallet.place_order(&Bytes::from_slice(&s.env, &msg), &sig_bytes(&s.env, &sig), &amount, &esc);
    (r, esc)
}

fn confirm(s: &mut Setup, refs: &[u32]) -> Vec<u32> {
    let msg = s.card.confirm(refs);
    let sig = s.card.sign(&msg);
    s.wallet.confirm_delivery(&Bytes::from_slice(&s.env, &msg), &sig_bytes(&s.env, &sig), &None)
}

// ------------------------------------------------------------------ tests

#[test]
fn full_order_flow_pays_supplier_gateways_platform() {
    let mut s = setup();
    let (g1, g2) = (Address::generate(&s.env), Address::generate(&s.env));
    let (order_ref, esc) = place(&mut s, 1, &[(1, 1)], USDC);
    assert_eq!(order_ref, 1);
    assert_eq!(s.token.balance(&esc), USDC);
    assert_eq!(s.token.balance(&s.wallet.address), 99 * USDC);
    assert_eq!(s.wallet.spent_today(), USDC);

    assert_eq!(confirm(&mut s, &[order_ref]), vec![&s.env, order_ref]);
    let g3 = Address::generate(&s.env);
    let received = s.wallet.release(&order_ref, &Some(g1.clone()), &Some(g3.clone()), &Some(g2.clone()));

    // 1 USDC: Trustless Work 0.3 %, platform 3 %, splitter 96.7 % split 9400:100:100:100.
    assert_eq!(received, 9_670_000);
    assert_eq!(s.token.balance(&s.tw_fee), 30_000);
    assert_eq!(s.token.balance(&s.platform), 300_000);
    assert_eq!(s.token.balance(&g1), 99_690);
    assert_eq!(s.token.balance(&g2), 99_690);
    assert_eq!(s.token.balance(&g3), 99_690);
    assert_eq!(s.token.balance(&s.coffee_supplier), 9_370_930); // 93.7 %
    assert_eq!(s.token.balance(&s.splitter), 0);
    let o = s.wallet.order(&order_ref).unwrap();
    assert_eq!(o.status, OrderStatus::Released);
    assert_eq!(o.items, Bytes::from_slice(&s.env, &[1, 1]));
}

#[test]
fn one_confirmation_covers_several_orders() {
    let mut s = setup();
    let (coffee, _) = place(&mut s, 1, &[(1, 1)], 9_000_000);
    let (cups_milk, _) = place(&mut s, 2, &[(2, 1), (3, 1)], 4 * USDC);
    confirm(&mut s, &[coffee, cups_milk]);
    s.wallet.release(&coffee, &None, &None, &None);
    s.wallet.release(&cups_milk, &None, &None, &None);
    assert!(s.token.balance(&s.coffee_supplier) > 0);
    assert!(s.token.balance(&s.service_provider) > 0);
}

#[test]
fn place_order_needs_only_operator_auth() {
    // No mock_all_auths: the wallet must authorise the escrow's nested token transfer itself.
    let mut s = setup();
    s.env.set_auths(&[]);
    let msg = s.card.order(1, &[(1, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let esc = escrow(&s, USDC);
    let msg = Bytes::from_slice(&s.env, &msg);
    let args = (msg.clone(), sig.clone(), USDC, esc.clone());

    // Without the operator's signature: rejected.
    assert!(s.wallet.try_place_order(&msg, &sig, &USDC, &esc).is_err());

    s.env.mock_auths(&[MockAuth {
        address: &s.operator,
        invoke: &MockAuthInvoke {
            contract: &s.wallet.address,
            fn_name: "place_order",
            args: args.into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    s.wallet.place_order(&msg, &sig, &USDC, &esc);
    assert_eq!(s.token.balance(&esc), USDC);
}

#[test]
fn release_needs_operator_auth() {
    let mut s = setup();
    let (r, _) = place(&mut s, 1, &[(1, 1)], USDC);
    confirm(&mut s, &[r]);
    s.env.set_auths(&[]);
    assert!(s.wallet.try_release(&r, &None, &None, &None).is_err());
}

#[test]
fn replayed_message_is_rejected() {
    let mut s = setup();
    let msg = s.card.order(1, &[(1, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let msg = Bytes::from_slice(&s.env, &msg);
    s.wallet.place_order(&msg, &sig, &USDC, &escrow(&s, USDC));
    let r = s.wallet.try_place_order(&msg, &sig, &USDC, &escrow(&s, USDC));
    assert_eq!(r.unwrap_err(), Ok(Error::CounterNotIncreasing));
}

#[test]
fn tampered_message_is_rejected() {
    let mut s = setup();
    let msg = s.card.order(1, &[(1, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let mut tampered = msg.clone();
    *tampered.last_mut().unwrap() = 9; // quantity 1 -> 9
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &tampered), &sig, &USDC, &escrow(&s, USDC));
    assert!(r.is_err());
    assert_eq!(s.wallet.device().last_counter, 0);
}

#[test]
fn high_s_signature_is_rejected() {
    let mut s = setup();
    let msg = s.card.order(1, &[(1, 1)]);
    let low = s.card.sign(&msg);
    let msg = Bytes::from_slice(&s.env, &msg);
    let r = s.wallet.try_place_order(&msg, &sig_bytes(&s.env, &high_s(&low)), &USDC, &escrow(&s, USDC));
    assert!(r.is_err());
    // The same message with the low-S form is accepted.
    s.wallet.place_order(&msg, &sig_bytes(&s.env, &low), &USDC, &escrow(&s, USDC));
}

#[test]
fn wrong_device_and_wrong_type_are_rejected() {
    let mut s = setup();
    let mut msg = s.card.order(1, &[(1, 1)]);
    msg[5] ^= 1; // device id
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &USDC, &escrow(&s, USDC));
    assert_eq!(r.unwrap_err(), Ok(Error::WrongDevice));

    let msg = s.card.confirm(&[1]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &USDC, &escrow(&s, USDC));
    assert_eq!(r.unwrap_err(), Ok(Error::WrongMessageType));
}

#[test]
fn limits_are_enforced() {
    let mut s = setup();
    let msg = s.card.order(1, &[(1, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let over = 5 * USDC + 1;
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &over, &escrow(&s, over));
    assert_eq!(r.unwrap_err(), Ok(Error::PerOrderLimitExceeded));

    for _ in 0..10 {
        place(&mut s, 2, &[(4, 1)], 5 * USDC);
    }
    assert_eq!(s.wallet.spent_today(), 50 * USDC);
    let msg = s.card.order(2, &[(4, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &1, &escrow(&s, 1));
    assert_eq!(r.unwrap_err(), Ok(Error::DailyLimitExceeded));

    // Next day the limit starts again.
    s.env.ledger().with_mut(|l| l.timestamp += 86_400);
    place(&mut s, 2, &[(4, 1)], USDC);
}

#[test]
fn unknown_payee_is_rejected() {
    let mut s = setup();
    let msg = s.card.order(3, &[(1, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &USDC, &escrow(&s, USDC));
    assert_eq!(r.unwrap_err(), Ok(Error::UnknownPayee));
}

#[test]
fn escrow_that_does_not_pay_the_splitter_is_rejected() {
    let mut s = setup();
    let esc = escrow(&s, USDC);
    let mock = MockEscrowClient::new(&s.env, &esc);
    let mut e = mock.get_escrow();
    e.roles.receiver = s.operator.clone();
    mock.init(&e);
    let msg = s.card.order(1, &[(1, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &USDC, &esc);
    assert_eq!(r.unwrap_err(), Ok(Error::EscrowMismatch));

    // Amount differs from the escrow amount.
    let msg = s.card.order(1, &[(1, 1)]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &(2 * USDC), &escrow(&s, USDC));
    assert_eq!(r.unwrap_err(), Ok(Error::EscrowMismatch));
}

#[test]
fn release_requires_confirmation() {
    let mut s = setup();
    let (r, _) = place(&mut s, 1, &[(1, 1)], USDC);
    assert_eq!(s.wallet.try_release(&r, &None, &None, &None).unwrap_err(), Ok(Error::WrongOrderStatus));
    let msg = s.card.confirm(&[99]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let res = s.wallet.try_confirm_delivery(&Bytes::from_slice(&s.env, &msg), &sig, &None);
    assert_eq!(res.unwrap_err(), Ok(Error::OrderNotFound));
}

#[test]
fn proof_is_reserved() {
    let mut s = setup();
    let (r, _) = place(&mut s, 1, &[(1, 1)], USDC);
    let msg = s.card.confirm(&[r]);
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let proof = Some(Bytes::from_slice(&s.env, b"nfc"));
    let res = s.wallet.try_confirm_delivery(&Bytes::from_slice(&s.env, &msg), &sig, &proof);
    assert_eq!(res.unwrap_err(), Ok(Error::ProofNotSupported));
}

#[test]
fn unconfirmed_order_expires_after_timeout() {
    let mut s = setup();
    let (r, esc) = place(&mut s, 1, &[(1, 1)], USDC);
    assert_eq!(s.wallet.try_expire(&r).unwrap_err(), Ok(Error::NotExpiredYet));
    s.env.ledger().with_mut(|l| l.timestamp += 7 * 86_400);
    s.wallet.expire(&r);
    assert!(MockEscrowClient::new(&s.env, &esc).get_escrow().flags.disputed);
    assert_eq!(s.wallet.order(&r).unwrap().status, OrderStatus::Expired);
}

#[test]
fn malformed_messages_are_rejected() {
    let mut s = setup();
    for bad in [&[1u8, 1][..], &[2u8, 1, 0, 0, 0, 0xA0, 0, 0, 0, 1, 1, 1, 1, 1][..]] {
        let sig = sig_bytes(&s.env, &s.card.sign(bad));
        let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, bad), &sig, &USDC, &escrow(&s, USDC));
        assert_eq!(r.unwrap_err(), Ok(Error::MalformedMessage));
    }
    let msg = s.card.order(1, &[(1, 0)]); // zero quantity
    let sig = sig_bytes(&s.env, &s.card.sign(&msg));
    let r = s.wallet.try_place_order(&Bytes::from_slice(&s.env, &msg), &sig, &USDC, &escrow(&s, USDC));
    assert_eq!(r.unwrap_err(), Ok(Error::MalformedMessage));
}

// ------------------------------------------------------------------ sales

/// A customer pays the sale price straight to the wallet (a plain token transfer).
fn customer_pays(s: &Setup, amount: i128) {
    let customer = Address::generate(&s.env);
    let asset = StellarAssetClient::new(&s.env, &s.token.address);
    asset.mint(&customer, &amount);
    s.token.transfer(&customer, &s.wallet.address, &amount);
}

#[test]
fn a_paid_sale_is_split_once_with_fixed_shares() {
    let s = setup();
    let owner = Address::generate(&s.env);
    assert_eq!(s.wallet.unsplit(), 0);
    assert_eq!(s.wallet.try_split_sale(&Some(owner.clone())).unwrap_err(), Ok(Error::NothingToSplit));

    customer_pays(&s, 2 * USDC);
    assert_eq!(s.wallet.unsplit(), 2 * USDC);
    assert_eq!(s.wallet.split_sale(&Some(owner.clone())), 0);
    assert_eq!(s.token.balance(&s.platform), 600_000); // 3 % of 2 USDC
    assert_eq!(s.token.balance(&owner), 400_000); // 2 %
    assert_eq!(s.token.balance(&s.wallet.address), 100 * USDC + 19_000_000); // 95 % stays
    // The same sale cannot be split twice.
    assert_eq!(s.wallet.try_split_sale(&Some(owner)).unwrap_err(), Ok(Error::NothingToSplit));
}

#[test]
fn without_a_gateway_owner_the_share_goes_to_the_fund() {
    let s = setup();
    customer_pays(&s, 4 * USDC);
    s.wallet.split_sale(&None);
    s.wallet.split_sale(&None);
    assert_eq!(s.token.balance(&s.fund), 800_000);
    assert_eq!(s.token.balance(&s.platform), 1_200_000);
}

#[test]
fn only_the_operator_splits_and_only_incoming_money() {
    let mut s = setup();
    customer_pays(&s, 2 * USDC);
    // Orders and withdrawals leave the unsplit amount alone.
    let (r, _) = place(&mut s, 1, &[(1, 2)], USDC);
    assert!(r > 0);
    s.wallet.withdraw(&Address::generate(&s.env), &USDC);
    assert_eq!(s.wallet.unsplit(), 2 * USDC);
    // A deposit recorded by the owner is not a sale.
    customer_pays(&s, 3 * USDC);
    s.wallet.record_deposit(&(3 * USDC));
    assert_eq!(s.wallet.unsplit(), 2 * USDC);
    assert_eq!(s.wallet.try_record_deposit(&(3 * USDC)).unwrap_err(), Ok(Error::AmountNotPositive));

    s.env.set_auths(&[]);
    s.env.mock_auths(&[MockAuth {
        address: &Address::generate(&s.env),
        invoke: &MockAuthInvoke {
            contract: &s.wallet.address,
            fn_name: "split_sale",
            args: (Option::<Address>::None,).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.wallet.try_split_sale(&None).is_err());
}

// ------------------------------------------------------------------ supplier acceptance

fn accept(s: &Setup, card: &mut Card, supplier: u8, refs: &[u32]) -> Result<Vec<u32>, Error> {
    let msg = card.accept(supplier, refs);
    let sig = card.sign(&msg);
    match s.wallet.try_accept_orders(&Bytes::from_slice(&s.env, &msg), &sig_bytes(&s.env, &sig)) {
        Ok(r) => Ok(r.unwrap()),
        Err(e) => Err(e.unwrap()),
    }
}

#[test]
fn a_supplier_with_a_card_must_accept_before_release() {
    let mut s = setup();
    let mut card_b = Card::supplier();
    s.wallet.set_supplier_device(&1, &Some(card_b.public_key(&s.env)), &0xB0);
    let (coffee, _) = place(&mut s, 1, &[(1, 1)], USDC);
    let (service, _) = place(&mut s, 2, &[(2, 1)], USDC);
    confirm(&mut s, &[coffee, service]);

    // Coffee (supplier 1 has a card): no release without its acceptance.
    assert_eq!(s.wallet.try_release(&coffee, &None, &None, &None).unwrap_err(), Ok(Error::NotAcceptedBySupplier));
    // Service (supplier 2 has no card): released as before.
    assert!(s.wallet.release(&service, &None, &None, &None) > 0);

    assert_eq!(accept(&s, &mut card_b, 1, &[coffee]), Ok(vec![&s.env, coffee]));
    assert!(s.wallet.accepted(&coffee).is_some());
    assert!(s.wallet.release(&coffee, &None, &None, &None) > 0);
    assert_eq!(s.token.balance(&s.coffee_supplier) > 0, true);
}

#[test]
fn acceptance_is_checked_like_the_machine_messages() {
    let mut s = setup();
    let mut card_b = Card::supplier();
    let (coffee, _) = place(&mut s, 1, &[(1, 1)], USDC);
    let (service, _) = place(&mut s, 2, &[(2, 1)], USDC);
    // No card registered for supplier 1 yet.
    assert_eq!(accept(&s, &mut card_b, 1, &[coffee]), Err(Error::UnknownSupplierDevice));
    s.wallet.set_supplier_device(&1, &Some(card_b.public_key(&s.env)), &0xB0);
    // A supplier accepts only its own orders.
    assert_eq!(accept(&s, &mut card_b, 1, &[service]), Err(Error::WrongSupplier));
    // Another key cannot accept for supplier 1.
    let mut other = Card::new();
    other.device_id = 0xB0;
    let msg = other.accept(1, &[coffee]);
    let sig = sig_bytes(&s.env, &other.sign(&msg));
    assert!(s.wallet.try_accept_orders(&Bytes::from_slice(&s.env, &msg), &sig).is_err()); // signature traps
    // Replay of an accepted message is rejected (counter).
    let msg = card_b.accept(1, &[coffee]);
    let sig = sig_bytes(&s.env, &card_b.sign(&msg));
    s.wallet.accept_orders(&Bytes::from_slice(&s.env, &msg), &sig);
    assert_eq!(
        s.wallet.try_accept_orders(&Bytes::from_slice(&s.env, &msg), &sig).unwrap_err(),
        Ok(Error::CounterNotIncreasing)
    );
    // The machine's counter is separate from the supplier card's.
    assert_eq!(s.wallet.supplier_device(&1).unwrap().last_counter, card_b.counter);
    // Removing the card lifts the rule.
    s.wallet.set_supplier_device(&1, &None, &0);
    assert!(s.wallet.supplier_device(&1).is_none());
}
