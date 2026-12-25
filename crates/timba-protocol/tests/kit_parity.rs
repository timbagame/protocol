//! Byte-for-byte parity with `@solana/kit` + `@timbagame/protocol` plans.
//! Fixtures are generated from the TypeScript packages (see fixtures/README).

use serde_json::Value;
use timba_protocol::contracts::{ContractVersion, GameType, PROGRAM_ID};
use timba_protocol::plans::{build_create_game_plan, ContractAdapter, CreateGameInput, GameInstructionInput};
use timba_protocol::transaction::{LegacyMessage, Transaction};
use timba_protocol::{Address, Instruction};

fn addr(s: &str) -> Address {
    Address::parse(s).unwrap()
}

fn tx(fee_payer: &Address, instructions: &[Instruction]) -> String {
    let blockhash = addr("4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM");
    let message = LegacyMessage::compile(fee_payer, &blockhash, instructions).unwrap();
    Transaction::from_message(&message).to_base64()
}

#[test]
fn plans_match_typescript() {
    let fixture: Value = serde_json::from_str(include_str!("fixtures/plans.json")).unwrap();
    let creator = addr("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin");
    let operator = addr("HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH");
    let mint = addr("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    let sol = addr("So11111111111111111111111111111111111111112");
    for version in [ContractVersion::V0_2_0, ContractVersion::V0_3_0] {
        let expected = &fixture[version.as_str()];
        let plan = build_create_game_plan(
            &CreateGameInput {
                creator,
                token_mint: mint,
                game_type: GameType::Giveaway,
                amount: 123_456_789,
                min_players: 2,
                max_players: 10,
                timeout_seconds: 3600,
                random_hash: vec![7; 32],
                oracle_operator: operator,
            },
            version,
            &PROGRAM_ID,
        )
        .unwrap();
        assert_eq!(plan.game.to_base58(), expected["game"]);
        assert_eq!(tx(&creator, &plan.instructions), expected["create"], "create {version}");

        let adapter = ContractAdapter::new(version, PROGRAM_ID);
        let join = adapter
            .build_join_plan(&GameInstructionInput {
                game: plan.game,
                player: operator,
                token_mint: sol,
                token_amount: Some(5000),
                authority: None,
            })
            .unwrap();
        assert_eq!(tx(&operator, &join.instructions), expected["join"], "join {version}");
        let refund = adapter
            .build_refund_plan(&GameInstructionInput {
                game: plan.game,
                player: operator,
                token_mint: mint,
                token_amount: None,
                authority: Some(creator),
            })
            .unwrap();
        assert_eq!(tx(&creator, &refund.instructions), expected["refund"], "refund {version}");
        let close = adapter.build_close_plan(&plan.game, &creator, &mint).unwrap();
        assert_eq!(tx(&creator, &close.instructions), expected["close"], "close {version}");
    }
}

#[test]
fn completion_instruction_matches_typescript() {
    use timba_protocol::contracts::{complete_game_instruction, find_game_pda, CompleteGameInput};
    let fixture: Value = serde_json::from_str(include_str!("fixtures/complete.json")).unwrap();
    let operator = addr(fixture["operator"].as_str().unwrap());
    let cases = fixture["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 4);
    for case in cases {
        let version = match case["version"].as_str().unwrap() {
            "0.2.0" => ContractVersion::V0_2_0,
            _ => ContractVersion::V0_3_0,
        };
        let random_hash = [case["randomHash"].as_u64().unwrap() as u8; 32];
        let instruction = complete_game_instruction(
            version,
            &CompleteGameInput {
                game: find_game_pda(&random_hash, &PROGRAM_ID),
                token_mint: addr(case["mint"].as_str().unwrap()),
                oracle_operator: operator,
                winner: addr(case["winner"].as_str().unwrap()),
                creator: addr(case["creator"].as_str().unwrap()),
                random_hash,
                secret_key: [case["secretKey"].as_u64().unwrap() as u8; 32],
                winner_index: case["winnerIndex"].as_u64().unwrap() as u32,
            },
            &PROGRAM_ID,
        );
        assert_eq!(tx(&operator, &[instruction]), case["tx"], "{case}");
    }
}

/// A legacy message with one instruction. `length` is the compact length of its data.
fn message_with_data(length: &[u8], data: &[u8]) -> Vec<u8> {
    let mut bytes = vec![1u8, 0, 0, 1];
    bytes.extend_from_slice(&[7; 32]);
    bytes.extend_from_slice(&[9; 32]);
    bytes.extend_from_slice(&[1, 0, 0]);
    bytes.extend_from_slice(length);
    bytes.extend_from_slice(data);
    bytes
}

fn hex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn compact_lengths_match_kit() {
    use timba_protocol::transaction::encode_short_u16;
    let fixture: Value = serde_json::from_str(include_str!("fixtures/shortvec.json")).unwrap();
    let encoded = fixture["encoded"].as_array().unwrap();
    assert_eq!(encoded.len(), 8);
    for case in encoded {
        let value = case[0].as_u64().unwrap() as usize;
        let mut bytes = Vec::new();
        encode_short_u16(&mut bytes, value);
        assert_eq!(bytes, hex(case[1].as_str().unwrap()), "{value}");
    }
    let decoded = fixture["decoded"].as_array().unwrap();
    assert_eq!(decoded.len(), 17);
    // The largest length kit reads is the largest one it writes.
    assert!(decoded.iter().any(|case| case[0] == "ffff03" && case[1] == 65_535));
    assert!(decoded.iter().any(|case| case[0] == "808004" && case[1].is_null()));
    for case in decoded {
        let length = hex(case[0].as_str().unwrap());
        // More data than the largest length kit reads, so a rejection is about the length itself.
        let message = LegacyMessage::deserialize(&message_with_data(&length, &vec![5; 70_000]));
        match case[1].as_u64() {
            Some(value) => assert_eq!(message.unwrap().instructions[0].data.len(), value as usize, "{case}"),
            None => assert_eq!(message.unwrap_err().to_string(), "Invalid shortvec length", "{case}"),
        }
    }
}
