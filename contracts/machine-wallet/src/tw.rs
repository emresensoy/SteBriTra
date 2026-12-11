//! Client and types of the Trustless Work single-release escrow contract.
//! Generated from the on-chain contract spec with
//! `stellar contract info interface --contract-id <escrow> --network testnet --output rust`
//! (escrow wasm sha256 prefix 7c3f7b2af92ad860, fetched 2026-12-11). Interface only, no Trustless Work code.
#![allow(dead_code, clippy::all)]
#[soroban_sdk::contractargs(name = "Args")]
#[soroban_sdk::contractclient(name = "Client")]
pub trait Contract {
    fn get_escrow(env: soroban_sdk::Env) -> Result<Escrow, ContractError>;
    fn fund_escrow(
        env: soroban_sdk::Env,
        signer: soroban_sdk::Address,
        expected_escrow: Escrow,
        amount: i128,
    ) -> Result<(), ContractError>;
    fn __constructor(env: soroban_sdk::Env);
    fn release_funds(
        env: soroban_sdk::Env,
        release_signer: soroban_sdk::Address,
        trustless_work_address: soroban_sdk::Address,
    ) -> Result<(), ContractError>;
    fn update_escrow(
        env: soroban_sdk::Env,
        plataform_address: soroban_sdk::Address,
        escrow_properties: Escrow,
    ) -> Result<Escrow, ContractError>;
    fn dispute_escrow(
        env: soroban_sdk::Env,
        signer: soroban_sdk::Address,
    ) -> Result<(), ContractError>;
    fn resolve_dispute(
        env: soroban_sdk::Env,
        dispute_resolver: soroban_sdk::Address,
        trustless_work_address: soroban_sdk::Address,
        distributions: soroban_sdk::Map<soroban_sdk::Address, i128>,
    ) -> Result<(), ContractError>;
    fn approve_milestone(
        env: soroban_sdk::Env,
        milestone_index: u32,
        approver: soroban_sdk::Address,
    ) -> Result<(), ContractError>;
    fn initialize_escrow(
        env: soroban_sdk::Env,
        escrow_properties: Escrow,
    ) -> Result<Escrow, ContractError>;
    fn extend_contract_ttl(
        env: soroban_sdk::Env,
        platform: soroban_sdk::Address,
        ledgers_to_extend: u32,
    ) -> Result<(), ContractError>;
    fn change_milestone_status(
        env: soroban_sdk::Env,
        milestone_index: u32,
        new_status: soroban_sdk::String,
        new_evidence: Option<soroban_sdk::String>,
        service_provider: soroban_sdk::Address,
    ) -> Result<(), ContractError>;
    fn withdraw_remaining_funds(
        env: soroban_sdk::Env,
        dispute_resolver: soroban_sdk::Address,
        trustless_work_address: soroban_sdk::Address,
        distributions: soroban_sdk::Map<soroban_sdk::Address, i128>,
    ) -> Result<(), ContractError>;
    fn get_escrow_by_contract_id(
        env: soroban_sdk::Env,
        contract_id: soroban_sdk::Address,
    ) -> Result<Escrow, ContractError>;
    fn get_multiple_escrow_balances(
        env: soroban_sdk::Env,
        addresses: soroban_sdk::Vec<soroban_sdk::Address>,
    ) -> Result<soroban_sdk::Vec<AddressBalance>, ContractError>;
    fn tw_new_single_release_escrow(
        env: soroban_sdk::Env,
        signer: soroban_sdk::Address,
        wasm_hash: soroban_sdk::BytesN<32>,
        salt: soroban_sdk::BytesN<32>,
        init_fn: soroban_sdk::Symbol,
        init_args: soroban_sdk::Vec<soroban_sdk::Val>,
        constructor_args: soroban_sdk::Vec<soroban_sdk::Val>,
    ) -> Result<(soroban_sdk::Address, soroban_sdk::Val), ContractError>;
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct Flags {
    pub disputed: bool,
    pub released: bool,
    pub resolved: bool,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct Roles {
    pub approver: soroban_sdk::Address,
    pub dispute_resolver: soroban_sdk::Address,
    pub platform: soroban_sdk::Address,
    pub receiver: soroban_sdk::Address,
    pub release_signer: soroban_sdk::Address,
    pub service_provider: soroban_sdk::Address,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct Escrow {
    pub amount: i128,
    pub description: soroban_sdk::String,
    pub engagement_id: soroban_sdk::String,
    pub flags: Flags,
    pub milestones: soroban_sdk::Vec<Milestone>,
    pub platform_fee: u32,
    pub receiver_memo: u32,
    pub roles: Roles,
    pub title: soroban_sdk::String,
    pub trustline: Trustline,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct Milestone {
    pub approved: bool,
    pub description: soroban_sdk::String,
    pub evidence: soroban_sdk::String,
    pub status: soroban_sdk::String,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct Trustline {
    pub address: soroban_sdk::Address,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct AddressBalance {
    pub address: soroban_sdk::Address,
    pub balance: i128,
    pub trustline_decimals: u32,
}
#[soroban_sdk::contracttype]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub enum DataKey {
    Escrow,
    Admin,
}
#[soroban_sdk::contracterror]
#[derive(Debug, Copy, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub enum ContractError {
    AmountCannotBeZero = 1,
    EscrowAlreadyInitialized = 2,
    EscrowNotFound = 3,
    OnlyReleaseSignerCanReleaseEarnings = 4,
    EscrowNotCompleted = 5,
    EscrowBalanceNotEnoughToSendEarnings = 6,
    OnlyPlatformAddressExecuteThisFunction = 7,
    OnlyServiceProviderChangeMilstoneStatus = 8,
    NoMilestoneDefined = 9,
    InvalidMileStoneIndex = 10,
    OnlyApproverChangeMilstoneFlag = 11,
    OnlyDisputeResolverCanExecuteThisFunction = 12,
    EscrowAlreadyInDispute = 13,
    EscrowNotInDispute = 14,
    InsufficientFundsForResolution = 15,
    EscrowOpenedForDisputeResolution = 16,
    Overflow = 17,
    Underflow = 18,
    DivisionError = 19,
    InsufficientApproverFundsForCommissions = 20,
    InsufficientServiceProviderFundsForCommissions = 21,
    MilestoneApprovedCantChangeEscrowProperties = 22,
    EscrowHasFunds = 23,
    EscrowAlreadyResolved = 24,
    TooManyEscrowsRequested = 25,
    UnauthorizedToChangeDisputeFlag = 26,
    TooManyMilestones = 27,
    ReceiverAndApproverFundsNotEqual = 28,
    AmountsToBeTransferredShouldBePositive = 38,
    DistributionsMustEqualEscrowBalance = 39,
    MilestoneHasAlreadyBeenApproved = 29,
    EmptyMilestoneStatus = 30,
    PlatformFeeTooHigh = 31,
    FlagsMustBeFalse = 32,
    EscrowPropertiesMismatch = 33,
    ApproverOrReceiverFundsLessThanZero = 34,
    EscrowAlreadyReleased = 35,
    IncompatibleEscrowWasmHash = 36,
    PlatformAddressCannotBeChanged = 37,
    DisputeResolverCannotDisputeTheEscrow = 40,
    TotalAmountCannotBeZero = 41,
    InsufficientFundsForEscrowFunding = 42,
    MilestoneToApproveDoesNotExist = 43,
    EscrowNotFullyProcessed = 44,
    TooManyDistributions = 45,
    MilestoneToUpdateDoesNotExist = 46,
}
#[soroban_sdk::contractevent(topics = ["tw_update"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct ChgEsc {
    pub platform: soroban_sdk::Address,
    pub engagement_id: soroban_sdk::String,
    pub new_escrow_properties: Escrow,
}
#[soroban_sdk::contractevent(topics = ["tw_release"], data_format = "single-value")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct DisEsc {
    pub release_signer: soroban_sdk::Address,
}
#[soroban_sdk::contractevent(topics = ["tw_fund"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct FundEsc {
    pub signer: soroban_sdk::Address,
    pub amount: i128,
}
#[soroban_sdk::contractevent(topics = ["tw_init"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct InitEsc {
    pub escrow: Escrow,
}
#[soroban_sdk::contractevent(topics = ["tw_ttl_extend"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct ExtTtlEvt {
    pub platform: soroban_sdk::Address,
    pub ledgers_to_extend: u32,
}
#[soroban_sdk::contractevent(topics = ["tw_dispute"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct EscrowDisputed {
    pub escrow: Escrow,
}
#[soroban_sdk::contractevent(topics = ["tw_disp_resolve"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct DisputeResolved {
    pub escrow: Escrow,
}
#[soroban_sdk::contractevent(topics = ["tw_ms_approve"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct MilestoneApproved {
    pub escrow: Escrow,
}
#[soroban_sdk::contractevent(topics = ["tw_ms_change"], data_format = "vec")]
#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
pub struct MilestoneStatusChanged {
    pub escrow: Escrow,
}
