// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {StakingVault} from "../src/StakingVault.sol";
import {SettlementEscrow} from "../src/SettlementEscrow.sol";
import {PrizePool} from "../src/PrizePool.sol";
import {MathGame} from "../src/MathGame.sol";
import {WordGame} from "../src/WordGame.sol";
import {AttestationRegistry} from "../src/AttestationRegistry.sol";

/// One-shot deployment to Arc.
///
///   export ARC_RPC_URL=https://rpc.mainnet.arc.io
///   export USDC_ADDRESS=0x…        # canonical USDC ERC-20 on Arc (6 decimals)
///   export OWNER=0x…               # owner / operations address
///   export OPERATOR=0x…            # optional, defaults to OWNER
///   export YIELD_DISTRIBUTOR=0x…    # optional, defaults to OWNER
///   forge script script/Deploy.arc.s.sol --rpc-url $ARC_RPC_URL --broadcast
contract DeployArc is Script {
    function run() external {
        address usdc = vm.envAddress("USDC_ADDRESS");
        address owner = vm.envAddress("OWNER");
        address operator = vm.envOr("OPERATOR", owner);
        address yieldDistributor = vm.envOr("YIELD_DISTRIBUTOR", owner);

        vm.startBroadcast();
        AttestationRegistry attestations = new AttestationRegistry();
        StakingVault vault = new StakingVault(usdc, owner, yieldDistributor);
        SettlementEscrow escrow = new SettlementEscrow(usdc, owner);
        PrizePool pool = new PrizePool(usdc, owner, operator);
        MathGame mathGame = new MathGame(usdc, owner, operator);
        WordGame wordGame = new WordGame(usdc, owner, operator);
        vm.stopBroadcast();

        console2.log("AttestationRegistry", address(attestations));
        console2.log("StakingVault     ", address(vault));
        console2.log("SettlementEscrow ", address(escrow));
        console2.log("PrizePool        ", address(pool));
        console2.log("MathGame         ", address(mathGame));
        console2.log("WordGame         ", address(wordGame));
    }
}
