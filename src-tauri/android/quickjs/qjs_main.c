/*
 * A minimal `qjs` for yt-dlp on Android (QuickJS-ng, see README.md).
 *
 * yt-dlp runs YouTube's playback challenges through a JavaScript runtime and only needs:
 *   qjs --help            prints "QuickJS-ng version X" (how yt-dlp detects the runtime)
 *   qjs --script FILE     runs FILE; its console.log output is the answer
 */
#include <stdio.h>
#include <string.h>

#include "quickjs-libc.h"
#include "quickjs.h"

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--help") == 0) {
        printf("QuickJS-ng version %s\nusage: qjs --script FILE\n", JS_GetVersion());
        return 0;
    }
    const char *file = NULL;
    if (argc == 3 && strcmp(argv[1], "--script") == 0) file = argv[2];
    else if (argc == 2 && argv[1][0] != '-') file = argv[1];
    if (!file) {
        fprintf(stderr, "usage: qjs --script FILE\n");
        return 2;
    }

    JSRuntime *rt = JS_NewRuntime();
    if (!rt) return 1;
    js_std_init_handlers(rt);
    JSContext *ctx = JS_NewContext(rt);
    if (!ctx) return 1;
    js_std_add_helpers(ctx, argc, argv); /* console.log, print, scriptArgs */

    int status = 0;
    size_t len;
    uint8_t *source = js_load_file(ctx, &len, file);
    if (!source) {
        fprintf(stderr, "qjs: can't read %s\n", file);
        status = 1;
    } else {
        JSValue result = JS_Eval(ctx, (const char *)source, len, file, JS_EVAL_TYPE_GLOBAL);
        js_free(ctx, source);
        if (JS_IsException(result)) {
            js_std_dump_error(ctx);
            status = 1;
        } else if (js_std_loop(ctx) != 0) { /* pending promises and timers */
            js_std_dump_error(ctx);
            status = 1;
        }
        JS_FreeValue(ctx, result);
    }

    fflush(stdout);
    js_std_free_handlers(rt);
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    return status;
}
