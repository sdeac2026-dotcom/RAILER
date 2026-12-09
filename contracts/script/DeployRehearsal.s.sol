// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {MockUSDC} from "../test/mocks/MockUSDC.sol";
import {StakingVault} from "../src/StakingVault.sol";
import {SettlementEscrow} from "../src/SettlementEscrow.sol";
import {PrizePool} from "../src/PrizePool.sol";
import {MathGame} from "../src/MathGame.sol";
import {WordGame} from "../src/WordGame.sol";
import {AttestationRegistry} from "../src/AttestationRegistry.sol";

/// CI / rehearsal deployment: the full stack plus MockUSDC (6 decimals) standing
/// in for the canonical Arc USDC, all in one broadcast. Runs against anvil
/// (chain 5042) via scripts/deploy_local.sh, which asserts on the output.
contract DeployRehearsal is Script {
    function run() external {
        uint256 chainId = block.chainid;
        require(chainId == 5042 || chainId == 5042002, "NOT_ARC_NETWORK");

        vm.startBroadcast();
        MockUSDC usdc = new MockUSDC();
        AttestationRegistry attestations = new AttestationRegistry();
        StakingVault vault = new StakingVault(address(usdc), msg.sender, msg.sender);
        SettlementEscrow escrow = new SettlementEscrow(address(usdc), msg.sender);
        PrizePool pool = new PrizePool(address(usdc), msg.sender, msg.sender);
        MathGame mathGame = new MathGame(address(usdc), msg.sender, msg.sender);
        WordGame wordGame = new WordGame(address(usdc), msg.sender, msg.sender);

        // Exercise the stack once: fund the vault and open a math round.
        usdc.mint(msg.sender, 1_000e6);
        usdc.approve(address(vault), 100e6);
        vault.deposit(100e6);
        usdc.approve(address(pool), 50e6);
        pool.contribute(50e6);
        vm.stopBroadcast();

        console2.log("usdc             ", address(usdc));
        console2.log("AttestationRegistry", address(attestations));
        console2.log("StakingVault     ", address(vault));
        console2.log("SettlementEscrow ", address(escrow));
        console2.log("PrizePool        ", address(pool));
        console2.log("MathGame         ", address(mathGame));
        console2.log("WordGame         ", address(wordGame));
        console2.log("vaultTotalStaked ", vault.totalStaked());
        console2.log("poolTotal        ", pool.poolTotal());
    }
}
