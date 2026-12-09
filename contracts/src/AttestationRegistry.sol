// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Append-only attestation registry. Anyone can attest; every entry is stored
/// on-chain with its schema, subject, data hash and URI, and emits an event.
contract AttestationRegistry {
    struct Attestation {
        address attester;
        bytes32 schema;
        address subject;
        bytes32 dataHash;
        string uri;
        uint64 at;
    }

    uint256 public nextId = 1;
    mapping(uint256 => Attestation) public attestations;

    event Attested(
        uint256 indexed id, address indexed attester, bytes32 indexed schema,
        address subject, bytes32 dataHash, string uri, uint64 at
    );

    function attest(bytes32 schema, address subject, bytes32 dataHash, string calldata uri)
        external returns (uint256 id)
    {
        id = nextId;
        nextId += 1;
        attestations[id] = Attestation({
            attester: msg.sender, schema: schema, subject: subject,
            dataHash: dataHash, uri: uri, at: uint64(block.timestamp)
        });
        emit Attested(id, msg.sender, schema, subject, dataHash, uri, uint64(block.timestamp));
    }

    function getAttestation(uint256 id) external view returns (Attestation memory) {
        return attestations[id];
    }
}
