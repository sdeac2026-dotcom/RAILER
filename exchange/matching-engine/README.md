# matching-engine

C++17 · header-only book · STL only · RAII.

```bash
cmake -B build && cmake --build build
./build/engine --smoke     # CI scenario checks
./build/engine             # interactive: B 100 10.5 / S 50 11 / C <id> / Q / X
```

Price-time priority: earlier orders at a price sit ahead; trades print at the
resting (maker) price. No raw pointers, no manual memory management — see
`SECURITY.md` for the language-wide checklist. Planned FIX adapter maps
New/Cancel onto this book and Allocation onto `SettlementEscrow` (docs/BANKING-RAILS.md).
