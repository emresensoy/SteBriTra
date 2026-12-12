extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, IssuerFlags},
    token::{StellarAssetClient, TokenClient},
    Env,
};

fn contract_err(e: Error) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(e as u32)
}

struct Setup<'a> {
    env: Env,
    splitter: SplitterClient<'a>,
    token: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    issuer: soroban_sdk::testutils::StellarAssetIssuer,
    wallet: Address,
    supplier: Address,
    fund: Address,
    platform: Address,
}

fn setup(platform_in_escrow: bool) -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(admin.clone());
    let token = TokenClient::new(&env, &asset.address());
    let sac = StellarAssetClient::new(&env, &asset.address());
    let fund = Address::generate(&env);
    let platform = Address::generate(&env);
    let config = Config {
        admin: admin.clone(),
        token: asset.address(),
        fund: fund.clone(),
        platform: platform.clone(),
        shares: Shares { supplier: 9400, order_gateway: 100, accept_gateway: 100, confirm_gateway: 100, platform: 300 },
        platform_in_escrow,
    };
    let id = env.register(Splitter, (config,));
    let splitter = SplitterClient::new(&env, &id);
    let wallet = Address::generate(&env);
    splitter.set_wallet(&wallet, &true);
    let supplier = Address::generate(&env);
    Setup { env, splitter, token, sac, issuer: asset.issuer(), wallet, supplier, fund, platform }
}

#[test]
fn splits_remaining_four_shares_when_platform_is_paid_by_escrow() {
    let s = setup(true);
    let (g1, g2, g3) = (Address::generate(&s.env), Address::generate(&s.env), Address::generate(&s.env));
    // 1 USDC order: Trustless Work releases 96.7 % to the splitter.
    s.sac.mint(&s.splitter.address, &9_670_000);
    s.splitter.distribute(&s.wallet, &7, &9_670_000, &s.supplier, &Some(g1.clone()), &Some(g2.clone()), &Some(g3.clone()));
    // 9_670_000 * 100 / 9700 = 99_690 (floor); the remainder goes to the supplier.
    assert_eq!(s.token.balance(&g1), 99_690);
    assert_eq!(s.token.balance(&g2), 99_690);
    assert_eq!(s.token.balance(&g3), 99_690);
    assert_eq!(s.token.balance(&s.supplier), 9_670_000 - 3 * 99_690);
    assert_eq!(s.token.balance(&s.platform), 0);
    assert_eq!(s.token.balance(&s.splitter.address), 0);
}

#[test]
fn pays_platform_when_not_paid_by_escrow() {
    let s = setup(false);
    let (g1, g2, g3) = (Address::generate(&s.env), Address::generate(&s.env), Address::generate(&s.env));
    s.sac.mint(&s.splitter.address, &10_000_000);
    s.splitter.distribute(&s.wallet, &1, &10_000_000, &s.supplier, &Some(g1.clone()), &Some(g2.clone()), &Some(g3.clone()));
    assert_eq!(s.token.balance(&s.supplier), 9_400_000);
    assert_eq!(s.token.balance(&g1), 100_000);
    assert_eq!(s.token.balance(&g2), 100_000);
    assert_eq!(s.token.balance(&g3), 100_000);
    assert_eq!(s.token.balance(&s.platform), 300_000);
}

#[test]
fn same_gateway_receives_all_its_shares() {
    let s = setup(false);
    let (g, other) = (Address::generate(&s.env), Address::generate(&s.env));
    s.sac.mint(&s.splitter.address, &10_000_000);
    // the machine's gateway carried the order and the confirmation, another one the acceptance
    s.splitter.distribute(&s.wallet, &1, &10_000_000, &s.supplier, &Some(g.clone()), &Some(other.clone()), &Some(g.clone()));
    assert_eq!(s.token.balance(&g), 200_000);
    assert_eq!(s.token.balance(&other), 100_000);
    s.sac.mint(&s.splitter.address, &10_000_000);
    s.splitter.distribute(&s.wallet, &2, &10_000_000, &s.supplier, &Some(g.clone()), &Some(g.clone()), &Some(g.clone()));
    assert_eq!(s.token.balance(&g), 500_000);
}

#[test]
fn unregistered_gateway_share_goes_to_fund() {
    let s = setup(false);
    let g = Address::generate(&s.env);
    s.sac.mint(&s.splitter.address, &10_000_000);
    s.splitter.distribute(&s.wallet, &1, &10_000_000, &s.supplier, &None, &None, &Some(g.clone()));
    assert_eq!(s.token.balance(&s.fund), 200_000);
    assert_eq!(s.token.balance(&g), 100_000);
}

#[test]
fn failed_gateway_transfer_goes_to_fund() {
    let s = setup(false);
    s.issuer.set_flag(IssuerFlags::RevocableFlag);
    let (g_ok, g_bad) = (Address::generate(&s.env), Address::generate(&s.env));
    // A deauthorised balance cannot receive: the same effect as a missing trustline.
    s.sac.set_authorized(&g_bad, &false);
    s.sac.mint(&s.splitter.address, &10_000_000);
    s.splitter.distribute(&s.wallet, &1, &10_000_000, &s.supplier, &Some(g_ok.clone()), &Some(g_bad.clone()), &Some(g_ok.clone()));
    assert_eq!(s.token.balance(&g_ok), 200_000);
    assert_eq!(s.token.balance(&g_bad), 0);
    assert_eq!(s.token.balance(&s.fund), 100_000);
    assert_eq!(s.token.balance(&s.supplier), 9_400_000);
}

#[test]
fn rejects_unknown_wallet() {
    let s = setup(false);
    s.sac.mint(&s.splitter.address, &10_000_000);
    let other = Address::generate(&s.env);
    let r = s.splitter.try_distribute(&other, &1, &10_000_000, &s.supplier, &None, &None, &None);
    assert_eq!(r.unwrap_err(), Ok(contract_err(Error::WalletNotAllowed)));
}

#[test]
fn rejects_amount_above_balance() {
    let s = setup(false);
    s.sac.mint(&s.splitter.address, &1_000);
    let r = s.splitter.try_distribute(&s.wallet, &1, &2_000, &s.supplier, &None, &None, &None);
    assert_eq!(r.unwrap_err(), Ok(contract_err(Error::InsufficientBalance)));
}

#[test]
fn rejects_shares_not_summing_to_10000() {
    let s = setup(false);
    let mut cfg = s.splitter.config();
    cfg.shares.platform = 299;
    let r = s.splitter.try_update_config(&cfg);
    assert_eq!(r.unwrap_err(), Ok(contract_err(Error::SharesMustSumTo10000)));
}
