// RAILER matching engine CLI.
//   ./engine --smoke   run the built-in scenario checks (used by CI)
//   ./engine           interactive book:
//     B <qty> <price>   buy order      S <qty> <price>   sell order
//     C <id>            cancel         Q                 quote (best bid/ask)
//     X                 exit
#include "order_book.hpp"

#include <cstdint>
#include <cstdio>
#include <iostream>
#include <sstream>
#include <string>

namespace {

int smoke() {
    railer::OrderBook book;
    int trades = 0;
    auto cb = [&](const railer::Trade& t) {
        ++trades;
        std::printf("TRADE taker=%llu maker=%llu px=%.2f qty=%llu\n",
                    static_cast<unsigned long long>(t.taker),
                    static_cast<unsigned long long>(t.maker),
                    t.price,
                    static_cast<unsigned long long>(t.qty));
    };

    book.add(railer::Side::Sell, 101.0, 100, cb);          // resting ask #1
    book.add(railer::Side::Buy, 102.0, 100, cb);           // crosses: 1 trade @101
    if (trades != 1) { std::puts("FAIL: expected 1 trade"); return 1; }

    book.add(railer::Side::Sell, 103.0, 50, cb);           // rests
    const std::uint64_t b2 = book.add(railer::Side::Buy, 104.0, 60, cb); // crosses @103, 10 rests @104
    if (trades != 2) { std::puts("FAIL: expected 2 trades"); return 1; }

    double bid = 0.0;
    double ask = 0.0;
    if (!book.best_bid(&bid) || bid != 104.0) { std::puts("FAIL: best bid"); return 1; }
    if (book.best_ask(&ask)) { std::puts("FAIL: asks should be empty"); return 1; }

    if (!book.cancel(b2)) { std::puts("FAIL: cancel remainder"); return 1; }
    double bid2 = 0.0;
    if (book.best_bid(&bid2)) { std::puts("FAIL: book should be bid-less"); return 1; }

    std::puts("SMOKE PASS");
    return 0;
}

void interactive() {
    railer::OrderBook book;
    std::puts("RAILER engine — B <qty> <price> | S <qty> <price> | C <id> | Q | X");
    std::string line;
    while (std::getline(std::cin, line)) {
        std::istringstream ss(line);
        char cmd = 0;
        if (!(ss >> cmd)) continue;
        if (cmd == 'X' || cmd == 'x') break;
        if (cmd == 'B' || cmd == 'S' || cmd == 'b' || cmd == 's') {
            std::uint64_t qty = 0;
            double price = 0.0;
            if (!(ss >> qty >> price)) { std::puts("usage: B <qty> <price>"); continue; }
            railer::Side side = (cmd == 'B' || cmd == 'b') ? railer::Side::Buy : railer::Side::Sell;
            const std::uint64_t id = book.add(side, price, qty, [](const railer::Trade& t) {
                std::printf("TRADE taker=%llu maker=%llu px=%.2f qty=%llu\n",
                            static_cast<unsigned long long>(t.taker),
                            static_cast<unsigned long long>(t.maker),
                            t.price, static_cast<unsigned long long>(t.qty));
            });
            std::printf("order id=%llu (depth %zu)\n",
                        static_cast<unsigned long long>(id), book.depth());
        } else if (cmd == 'C' || cmd == 'c') {
            std::uint64_t id = 0;
            if (!(ss >> id)) { std::puts("usage: C <id>"); continue; }
            std::puts(book.cancel(id) ? "cancelled" : "unknown id");
        } else if (cmd == 'Q' || cmd == 'q') {
            double bid = 0, ask = 0;
            const bool b = book.best_bid(&bid);
            const bool a = book.best_ask(&ask);
            std::printf("bid %s ask %s depth %zu\n",
                        b ? std::to_string(bid).c_str() : "-",
                        a ? std::to_string(ask).c_str() : "-",
                        book.depth());
        } else {
            std::puts("unknown command");
        }
    }
}

} // namespace

int main(int argc, char** argv) {
    if (argc > 1 && std::string(argv[1]) == "--smoke") return smoke();
    if (argc > 1 && std::string(argv[1]) == "--help") {
        std::puts("usage: engine [--smoke]");
        return 0;
    }
    interactive();
    return 0;
}
