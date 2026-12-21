#![cfg(test)]

use super::*;
use escrow::{EscrowContract, EscrowContractClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, BytesN, Env, Vec,
};

fn create_token_contract<'a>(env: &Env, admin: &Address) -> (token::Client<'a>, token::StellarAssetClient<'a>) {
    let contract_address = env.register_stellar_asset_contract_v2(admin.clone()).address();
    (
        token::Client::new(env, &contract_address),
        token::StellarAssetClient::new(env, &contract_address),
    )
}

fn sample_hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

fn plan(env: &Env, bps: &[u32]) -> Vec<Milestone> {
    let mut v = Vec::new(env);
    for (i, b) in bps.iter().enumerate() {
        v.push_back(Milestone {
            title_hash: sample_hash(env, (i + 1) as u8),
            release_bps: *b,
            status: MilestoneStatus::Pending,
            evidence_hash: None,
        });
    }
    v
}

fn try_init(bps: &[u32]) -> bool {
    let env = Env::default();
    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (a, b, c) = (Address::generate(&env), Address::generate(&env), Address::generate(&env));
    client.try_initialize(&a, &b, &c, &plan(&env, bps)).is_ok()
}

#[test]
fn initialize_accepts_valid_plans() {
    assert!(try_init(&[10000]));
    assert!(try_init(&[3333, 3333, 3334]));
    assert!(try_init(&[2500, 2500, 5000]));
}

#[test]
fn initialize_rejects_invalid_plans() {
    assert!(!try_init(&[]));
    assert!(!try_init(&[5000, 4000]));
    assert!(!try_init(&[6000, 6000]));
    assert!(!try_init(&[0, 10000]));
    assert!(!try_init(&[0]));
}

#[test]
fn remainder_goes_to_final_release() {
    // 3 milestones of 33.33/33.33/33.34% on 100 raised: 33 + 33 + remainder 34.
    let total: i128 = 100;
    let bps = [3333u32, 3333, 3334];
    let mut released: i128 = 0;
    for (i, b) in bps.iter().enumerate() {
        let is_last = i == bps.len() - 1;
        released += release_amount_for(total, *b, released, is_last);
    }
    assert_eq!(released, total);
}

#[test]
fn total_withdrawn_equals_total_raised_across_n_milestones() {
    for n in 1u32..=10 {
        let base = 10000 / n;
        let mut bps = [base; 10];
        bps[(n - 1) as usize] += 10000 - base * n;
        for total in [1i128, 7, 99, 1_000_003, 123_456_789_012_345] {
            let mut released: i128 = 0;
            for i in 0..n {
                released += release_amount_for(total, bps[i as usize], released, i == n - 1);
            }
            assert_eq!(released, total, "n={} total={}", n, total);
        }
    }
}

#[test]
#[should_panic(expected = "Already initialized")]
fn test_double_initialize_panics() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    let p = plan(&env, &[5000, 5000]);
    client.initialize(&creator, &platform, &escrow, &p);
    client.initialize(&creator, &platform, &escrow, &p);
}

#[test]
fn test_get_milestone_and_get_all_milestones() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    let p = plan(&env, &[3000, 7000]);
    client.initialize(&creator, &platform, &escrow, &p);

    let m0 = client.get_milestone(&0);
    assert_eq!(m0.release_bps, 3000);
    assert_eq!(m0.status, MilestoneStatus::Pending);
    assert_eq!(m0.evidence_hash, None);

    let m1 = client.get_milestone(&1);
    assert_eq!(m1.release_bps, 7000);
    assert_eq!(m1.status, MilestoneStatus::Pending);

    let all = client.get_all_milestones();
    assert_eq!(all.len(), 2);
}

#[test]
fn test_submit_milestone_workflow() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    let p = plan(&env, &[5000, 5000]);
    client.initialize(&creator, &platform, &escrow, &p);

    let evidence = sample_hash(&env, 99);
    client.submit_milestone(&0, &evidence);

    let m0 = client.get_milestone(&0);
    assert_eq!(m0.status, MilestoneStatus::Submitted);
    assert_eq!(m0.evidence_hash, Some(evidence));
}

#[test]
fn test_submit_milestone_auth() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    let p = plan(&env, &[10000]);
    client.initialize(&creator, &platform, &escrow, &p);

    let evidence = sample_hash(&env, 1);
    client.submit_milestone(&0, &evidence);

    assert!(env.auths().iter().any(|(addr, _)| addr == &creator));
}

#[test]
#[should_panic(expected = "Milestone already submitted or approved")]
fn test_submit_already_submitted_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));

    let evidence = sample_hash(&env, 1);
    client.submit_milestone(&0, &evidence);
    client.submit_milestone(&0, &evidence);
}

#[test]
#[should_panic(expected = "Invalid index")]
fn test_submit_invalid_index_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));

    let evidence = sample_hash(&env, 1);
    client.submit_milestone(&5, &evidence);
}

#[test]
fn test_reject_and_resubmit_milestone() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));

    // Submit milestone
    let ev1 = sample_hash(&env, 1);
    client.submit_milestone(&0, &ev1);
    assert_eq!(client.get_milestone(&0).status, MilestoneStatus::Submitted);

    // Platform rejects
    let reason = sample_hash(&env, 0xEE);
    client.reject_milestone(&0, &reason);
    assert_eq!(client.get_milestone(&0).status, MilestoneStatus::Rejected);

    // Creator can re-submit after rejection
    let ev2 = sample_hash(&env, 2);
    client.submit_milestone(&0, &ev2);
    let m = client.get_milestone(&0);
    assert_eq!(m.status, MilestoneStatus::Submitted);
    assert_eq!(m.evidence_hash, Some(ev2));
}

#[test]
#[should_panic(expected = "Milestone not submitted")]
fn test_reject_pending_milestone_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));

    let reason = sample_hash(&env, 0xEE);
    client.reject_milestone(&0, &reason);
}

#[test]
#[should_panic(expected = "Milestone not submitted")]
fn test_approve_pending_milestone_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));

    client.approve_milestone(&0);
}

#[test]
fn test_end_to_end_milestone_release_with_escrow() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let token_admin = Address::generate(&env);
    let (token_client, stellar_client) = create_token_contract(&env, &token_admin);

    let creator = Address::generate(&env);
    let platform = Address::generate(&env);
    let contributor = Address::generate(&env);

    stellar_client.mint(&contributor, &1000);

    // Register Milestones contract and Escrow contract
    let milestones_id = env.register(MilestonesContract, ());
    let milestones_client = MilestonesContractClient::new(&env, &milestones_id);

    let escrow_id = env.register(EscrowContract, ());
    let escrow_client = EscrowContractClient::new(&env, &escrow_id);

    // Initialize Escrow with Milestones contract address as admin
    escrow_client.initialize(&milestones_id, &1u64, &1000i128, &500u64, &token_client.address);

    // Initialize Milestones contract with 3 milestones: 30%, 30%, 40%
    let p = plan(&env, &[3000, 3000, 4000]);
    milestones_client.initialize(&creator, &platform, &escrow_id, &p);

    // Contributor deposits 1000 into Escrow
    escrow_client.deposit(&contributor, &1000);
    assert_eq!(escrow_client.get_total_raised(), 1000);
    assert_eq!(token_client.balance(&escrow_id), 1000);
    assert_eq!(token_client.balance(&creator), 0);

    // --- Milestone 0 (30%) ---
    let ev0 = sample_hash(&env, 0);
    milestones_client.submit_milestone(&0, &ev0);
    milestones_client.approve_milestone(&0);

    assert_eq!(milestones_client.get_milestone(&0).status, MilestoneStatus::Approved);
    assert_eq!(token_client.balance(&creator), 300);
    assert_eq!(token_client.balance(&escrow_id), 700);

    // --- Milestone 1 (30%) - Reject then re-submit and approve ---
    let ev1_draft = sample_hash(&env, 1);
    milestones_client.submit_milestone(&1, &ev1_draft);
    milestones_client.reject_milestone(&1, &sample_hash(&env, 0xAA));
    assert_eq!(milestones_client.get_milestone(&1).status, MilestoneStatus::Rejected);

    let ev1_final = sample_hash(&env, 2);
    milestones_client.submit_milestone(&1, &ev1_final);
    milestones_client.approve_milestone(&1);

    assert_eq!(milestones_client.get_milestone(&1).status, MilestoneStatus::Approved);
    assert_eq!(token_client.balance(&creator), 600);
    assert_eq!(token_client.balance(&escrow_id), 400);

    // --- Milestone 2 (40% - Final Milestone) ---
    let ev2 = sample_hash(&env, 3);
    milestones_client.submit_milestone(&2, &ev2);
    milestones_client.approve_milestone(&2);

    assert_eq!(milestones_client.get_milestone(&2).status, MilestoneStatus::Approved);
    // All 1000 tokens released to creator
    assert_eq!(token_client.balance(&creator), 1000);
    assert_eq!(token_client.balance(&escrow_id), 0);
}

#[test]
fn test_end_to_end_dust_sweeping_on_final_release() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let token_admin = Address::generate(&env);
    let (token_client, stellar_client) = create_token_contract(&env, &token_admin);

    let creator = Address::generate(&env);
    let platform = Address::generate(&env);
    let contributor = Address::generate(&env);

    // 100 tokens raised total across 3333, 3333, 3334 bps
    stellar_client.mint(&contributor, &100);

    let milestones_id = env.register(MilestonesContract, ());
    let milestones_client = MilestonesContractClient::new(&env, &milestones_id);

    let escrow_id = env.register(EscrowContract, ());
    let escrow_client = EscrowContractClient::new(&env, &escrow_id);

    escrow_client.initialize(&milestones_id, &1u64, &100i128, &500u64, &token_client.address);
    let p = plan(&env, &[3333, 3333, 3334]);
    milestones_client.initialize(&creator, &platform, &escrow_id, &p);

    escrow_client.deposit(&contributor, &100);

    // Milestone 0: (100 * 3333) / 10000 = 33 tokens
    milestones_client.submit_milestone(&0, &sample_hash(&env, 0));
    milestones_client.approve_milestone(&0);
    assert_eq!(token_client.balance(&creator), 33);

    // Milestone 1: (100 * 3333) / 10000 = 33 tokens
    milestones_client.submit_milestone(&1, &sample_hash(&env, 1));
    milestones_client.approve_milestone(&1);
    assert_eq!(token_client.balance(&creator), 66);

    // Milestone 2 (Final): sweeps remaining 100 - 66 = 34 tokens
    milestones_client.submit_milestone(&2, &sample_hash(&env, 2));
    milestones_client.approve_milestone(&2);
    assert_eq!(token_client.balance(&creator), 100);
    assert_eq!(token_client.balance(&escrow_id), 0);
}

#[test]
fn release_amount_rounds_down_for_non_final_milestones() {
    assert_eq!(release_amount_for(1, 3333, 0, false), 0);
    assert_eq!(release_amount_for(10, 3333, 0, false), 3);
    assert_eq!(release_amount_for(99, 5000, 0, false), 49);
    assert_eq!(release_amount_for(9999, 1, 0, false), 0);
}

#[test]
fn zero_total_releases_nothing() {
    for bps in [1u32, 3333, 10000] {
        assert_eq!(release_amount_for(0, bps, 0, false), 0);
        assert_eq!(release_amount_for(0, bps, 0, true), 0);
    }
}

#[test]
fn max_bps_releases_full_amount_when_not_last() {
    assert_eq!(release_amount_for(1_000_000, 10000, 0, false), 1_000_000);
    // Largest total whose `total * 10000` still fits in i128.
    let max_safe = i128::MAX / (TOTAL_BPS as i128);
    assert_eq!(release_amount_for(max_safe, 10000, 0, false), max_safe);
}

#[test]
fn final_release_sweeps_remainder_at_i128_bounds() {
    assert_eq!(release_amount_for(1000, 10000, 333, true), 667);
    assert_eq!(release_amount_for(i128::MAX, 10000, 0, true), i128::MAX);
}

#[test]
#[should_panic]
fn release_amount_overflow_on_oversized_total_panics() {
    // total * bps overflows i128 for non-final milestones; must not silently wrap.
    release_amount_for(i128::MAX, 10000, 0, false);
}

#[test]
fn initialize_rejects_bps_above_total_and_oversized_plans() {
    assert!(!try_init(&[10001]));
    assert!(!try_init(&[10000, 1]));
    assert!(!try_init(&[u32::MAX]));

    // Exactly MAX_MILESTONES (32) entries summing to 10000 is valid.
    let mut at_limit = [312u32; 32];
    for b in at_limit[16..].iter_mut() {
        *b = 313;
    }
    assert!(try_init(&at_limit));

    // One more entry than the limit is rejected even if the sum is correct.
    let mut over_limit = [303u32; 33];
    over_limit[32] = 304;
    assert!(!try_init(&over_limit));
}

#[test]
fn test_end_to_end_balances_conserved_with_uneven_amounts() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let token_admin = Address::generate(&env);
    let (token_client, stellar_client) = create_token_contract(&env, &token_admin);

    let creator = Address::generate(&env);
    let platform = Address::generate(&env);
    let contributor = Address::generate(&env);
    stellar_client.mint(&contributor, &1001);

    let milestones_id = env.register(MilestonesContract, ());
    let milestones_client = MilestonesContractClient::new(&env, &milestones_id);
    let escrow_id = env.register(EscrowContract, ());
    let escrow_client = EscrowContractClient::new(&env, &escrow_id);

    escrow_client.initialize(&milestones_id, &1u64, &1000i128, &500u64, &token_client.address);
    milestones_client.initialize(&creator, &platform, &escrow_id, &plan(&env, &[3333, 3333, 3334]));
    escrow_client.deposit(&contributor, &1001);

    // 1001 * 3333 / 10000 = 333 twice; the final milestone sweeps the remaining 335.
    let expected = [333i128, 333, 335];
    let mut released: i128 = 0;
    for (i, amount) in expected.iter().enumerate() {
        let index = i as u32;
        milestones_client.submit_milestone(&index, &sample_hash(&env, index as u8));
        milestones_client.approve_milestone(&index);

        released += *amount;
        assert_eq!(token_client.balance(&creator), released);
        assert_eq!(token_client.balance(&escrow_id), 1001 - released);
        // Escrow accounting invariant: funds held + funds released == total raised.
        assert_eq!(
            token_client.balance(&creator) + token_client.balance(&escrow_id),
            escrow_client.get_total_raised()
        );
        // Every approval is consumed by its execution.
        assert_eq!(escrow_client.get_approved_withdrawal(), 0);
    }
    assert_eq!(released, 1001);
}

#[test]
fn test_platform_rotation_requires_acceptance() {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    let new_platform = Address::generate(&env);
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));

    client.propose_platform(&new_platform);
    client.accept_platform();
    client.set_paused(&true);
    assert!(client.is_paused());
}

#[test]
fn test_paused_blocks_milestone_submission() {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));
    client.set_paused(&true);
    assert!(client.try_submit_milestone(&0, &sample_hash(&env, 1)).is_err());
}

#[test]
fn test_unauthorized_approve_and_reject_fail() {
    // No auths are mocked: the platform's require_auth() must reject both calls.
    let env = Env::default();
    let id = env.register(MilestonesContract, ());
    let client = MilestonesContractClient::new(&env, &id);
    let (creator, platform, escrow) = (
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    );
    client.initialize(&creator, &platform, &escrow, &plan(&env, &[10000]));

    assert!(client.try_approve_milestone(&0).is_err());
    assert!(client.try_reject_milestone(&0, &sample_hash(&env, 0xEE)).is_err());
    assert_eq!(client.get_milestone(&0).status, MilestoneStatus::Pending);
}

#[test]
fn test_double_release_does_not_pay_twice() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let token_admin = Address::generate(&env);
    let (token_client, stellar_client) = create_token_contract(&env, &token_admin);

    let creator = Address::generate(&env);
    let platform = Address::generate(&env);
    let contributor = Address::generate(&env);
    stellar_client.mint(&contributor, &1000);

    let milestones_id = env.register(MilestonesContract, ());
    let milestones_client = MilestonesContractClient::new(&env, &milestones_id);
    let escrow_id = env.register(EscrowContract, ());
    let escrow_client = EscrowContractClient::new(&env, &escrow_id);

    escrow_client.initialize(&milestones_id, &1u64, &1000i128, &500u64, &token_client.address);
    milestones_client.initialize(&creator, &platform, &escrow_id, &plan(&env, &[3000, 3000, 4000]));
    escrow_client.deposit(&contributor, &1000);

    milestones_client.submit_milestone(&0, &sample_hash(&env, 0));
    milestones_client.approve_milestone(&0);
    assert_eq!(token_client.balance(&creator), 300);

    // Approving the same milestone again must fail and move no funds.
    assert!(milestones_client.try_approve_milestone(&0).is_err());
    // Re-submitting an already-approved milestone must fail as well.
    assert!(milestones_client.try_submit_milestone(&0, &sample_hash(&env, 9)).is_err());

    assert_eq!(milestones_client.get_milestone(&0).status, MilestoneStatus::Approved);
    assert_eq!(token_client.balance(&creator), 300);
    assert_eq!(token_client.balance(&escrow_id), 700);
}

#[test]
fn test_out_of_order_approval_conserves_total() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let token_admin = Address::generate(&env);
    let (token_client, stellar_client) = create_token_contract(&env, &token_admin);

    let creator = Address::generate(&env);
    let platform = Address::generate(&env);
    let contributor = Address::generate(&env);
    stellar_client.mint(&contributor, &1000);

    let milestones_id = env.register(MilestonesContract, ());
    let milestones_client = MilestonesContractClient::new(&env, &milestones_id);
    let escrow_id = env.register(EscrowContract, ());
    let escrow_client = EscrowContractClient::new(&env, &escrow_id);

    escrow_client.initialize(&milestones_id, &1u64, &1000i128, &500u64, &token_client.address);
    milestones_client.initialize(&creator, &platform, &escrow_id, &plan(&env, &[3000, 3000, 4000]));
    escrow_client.deposit(&contributor, &1000);

    // Final milestone approved first: it is not the last approval, so it pays its share only.
    milestones_client.submit_milestone(&2, &sample_hash(&env, 2));
    milestones_client.approve_milestone(&2);
    assert_eq!(token_client.balance(&creator), 400);

    // Rejected milestone cannot be approved without being re-submitted.
    milestones_client.submit_milestone(&1, &sample_hash(&env, 1));
    milestones_client.reject_milestone(&1, &sample_hash(&env, 0xAA));
    assert!(milestones_client.try_approve_milestone(&1).is_err());

    milestones_client.submit_milestone(&0, &sample_hash(&env, 0));
    milestones_client.approve_milestone(&0);
    assert_eq!(token_client.balance(&creator), 700);

    // Last approval sweeps the remainder so the full raise is paid out.
    milestones_client.submit_milestone(&1, &sample_hash(&env, 3));
    milestones_client.approve_milestone(&1);
    assert_eq!(token_client.balance(&creator), 1000);
    assert_eq!(token_client.balance(&escrow_id), 0);
}
