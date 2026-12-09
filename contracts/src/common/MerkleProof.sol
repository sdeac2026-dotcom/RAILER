// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Sorted-pair keccak256 Merkle proofs. Leaf for a word: keccak256(bytes(word)).
/// Matches tools/wordlist_merkle.py: parent = keccak256(a ‖ b), smaller node first.
library MerkleProof {
    function verify(bytes32[] memory proof, bytes32 root, bytes32 leaf)
        internal pure returns (bool)
    {
        bytes32 node = leaf;
        for (uint256 i = 0; i < proof.length; i++) {
            node = _hashPair(proof[i], node);
        }
        return node == root;
    }

    function _hashPair(bytes32 a, bytes32 b) private pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }
}
