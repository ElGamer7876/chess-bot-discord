// Adapter for Flutteraji's MIT-licensed C API. The server validates its output
// against the authoritative game position before applying any move.
#include <cstdio>
#include <cstdlib>
#include "api.h"

int main(int argc, char** argv) {
    if (argc != 4) return 2;
    char* end = nullptr;
    const long iterations = std::strtol(argv[2], &end, 10);
    if (!end || *end || iterations < 1 || iterations > 100000) return 2;
    void* engine = engine_create();
    if (!engine) return 1;
    if (!engine_set_position(engine, argv[1]) || !engine_load_nnue(engine, argv[3])) {
        engine_destroy(engine);
        return 1;
    }
    engine_search(engine, static_cast<int>(iterations));
    const char* move = engine_get_best_move(engine);
    if (!move || !*move) {
        engine_destroy(engine);
        return 1;
    }
    std::printf("%s\n", move);
    engine_destroy(engine);
    return 0;
}

