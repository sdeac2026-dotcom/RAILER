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
///   export ARC_RPC_URL=https://rpc.mainnet.arc.io   # or testnet RPC
///   export OWNER=0x…                                 # owner / operations address
///   export OPERATOR=0x…                              # optional, defaults to OWNER
///   export YIELD_DISTRIBUTOR=0x…                    # optional, defaults to OWNER
///   export DEPLOY_USDC=0x…                           # optional, defaults to canonical Arc USDC
///   forge script script/Deploy.arc.s.sol --rpc-url $ARC_RPC_URL --broadcast
///
/// After broadcasting, the run/<chain>-<run>/deploy-latest.json manifest written by
/// forge contains every deployed address; scripts/deployment_manifest.py reshapes
/// it into api/sdk/arcusdc/deployments.json for the services. The script refuses
/// to run against a chain other than Arc mainnet (5042) or testnet (5042002).
contract DeployArc is Script {
    /// Canonical USDC ERC-20 on Arc — same address on mainnet and testnet.
    /// Source: docs.arc.io/arc/references/contract-addresses.md (6 decimals via ERC-20).
    address constant CANONICAL_USDC = 0x3600000000000000000000000000000000000000;

    uint256 constant ARC_MAINNET = 5042;
    uint256 constant ARC_TESTNET = 5042002;

    function run() external {
        // Fail fast on the wrong chain — deploying against an unexpected network
        // is exactly the kind of silent misconfiguration this stack rejects.
        uint256 chainId = block.chainid;
        require(
            chainId == ARC_MAINNET || chainId == ARC_TESTNET,
            "NOT_ARC_NETWORK"
        );

        address usdc = vm.envOr("DEPLOY_USDC", CANONICAL_USDC);
        address owner = vm.envAddress("OWNER");
        require(owner != address(0), "ZERO_OWNER");
        address operator = vm.envOr("OPERATOR", owner);
        address yieldDistributor = vm.envOr("YIELD_DISTRIBUTOR", owner);

        // Fail fast on a misconfigured USDC: the canonical ERC-20 interface must
        // expose 6 decimals on Arc. A wrong token address would silently break
        // every amount in the system.
        (, bytes memory dec) = usdc.staticcall(abi.encodeWithSignature("decimals()"));
        require(dec.length == 32 && abi.decode(dec, (uint8)) == 6, "BAD_USDC_DECIMALS");

        vm.startBroadcast();
        AttestationRegistry attestations = new AttestationRegistry();
        StakingVault vault = new StakingVault(usdc, owner, yieldDistributor);
        SettlementEscrow escrow = new SettlementEscrow(usdc, owner);
        PrizePool pool = new PrizePool(usdc, owner, operator);
        MathGame mathGame = new MathGame(usdc, owner, operator);
        WordGame wordGame = new WordGame(usdc, owner, operator);
        vm.stopBroadcast();

        console2.log("chain            ", chainId);
        console2.log("usdc             ", usdc);
        console2.log("owner            ", owner);
        console2.log("operator         ", operator);
        console2.log("yieldDistributor ", yieldDistributor);
        console2.log("AttestationRegistry", address(attestations));
        console2.log("StakingVault     ", address(vault));
        console2.log("SettlementEscrow ", address(escrow));
        console2.log("PrizePool        ", address(pool));
        console2.log("MathGame         ", address(mathGame));
        console2.log("WordGame         ", address(wordGame));
    }
}
