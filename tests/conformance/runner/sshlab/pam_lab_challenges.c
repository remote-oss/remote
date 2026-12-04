/* pam_lab_challenges: the `challenges` variant's PAM module (athena on kit #218, item 4). Lab fixture code.
 *
 * Asks the case's own challenges, in order, through the PAM conversation (keyboard-interactive in sshd), and succeeds
 * only if every answer is the run's lab value for it. The challenges come from a root-only file, never a command line:
 * /etc/lab/challenges holds one record per challenge, <echo 0|1>:<text hex>:<answer hex>, comma-separated, so every
 * byte of a text (trailing spaces included) reaches the prompt exactly. Every challenge is asked even after a wrong
 * answer, so a case observes the same prompts whatever it types.
 */
#define PAM_SM_AUTH
#include <security/pam_modules.h>
#include <security/pam_ext.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHALLENGES "/etc/lab/challenges"
#define MAX_FILE 65536

static int hexval(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

/* hex [s, s+n) into a new NUL-terminated string; NULL on bad hex or an embedded NUL */
static char *unhex(const char *s, size_t n) {
    if (n % 2) return NULL;
    char *out = malloc(n / 2 + 1);
    if (!out) return NULL;
    for (size_t i = 0; i < n / 2; i++) {
        int hi = hexval(s[2 * i]), lo = hexval(s[2 * i + 1]);
        if (hi < 0 || lo < 0 || (hi == 0 && lo == 0)) { free(out); return NULL; }
        out[i] = (char)(hi * 16 + lo);
    }
    out[n / 2] = '\0';
    return out;
}

PAM_EXTERN int pam_sm_authenticate(pam_handle_t *pamh, int flags, int argc, const char **argv) {
    (void)flags; (void)argc; (void)argv;
    FILE *f = fopen(CHALLENGES, "r");
    if (!f) return PAM_AUTH_ERR;
    char *buf = malloc(MAX_FILE + 1);
    size_t len = buf ? fread(buf, 1, MAX_FILE, f) : 0;
    fclose(f);
    if (!buf || len == 0) { free(buf); return PAM_AUTH_ERR; }
    buf[len] = '\0';
    int asked = 0, ok = 1;
    char *rec = buf;
    while (rec && *rec) {
        char *next = strchr(rec, ',');
        if (next) *next++ = '\0';
        char *c1 = strchr(rec, ':'), *c2 = c1 ? strchr(c1 + 1, ':') : NULL;
        if (!c1 || !c2 || c1 - rec != 1 || (rec[0] != '0' && rec[0] != '1')) { free(buf); return PAM_AUTH_ERR; }
        char *text = unhex(c1 + 1, (size_t)(c2 - c1 - 1)), *answer = unhex(c2 + 1, strlen(c2 + 1));
        if (!text || !answer) { free(text); free(answer); free(buf); return PAM_AUTH_ERR; }
        char *resp = NULL;
        int r = pam_prompt(pamh, rec[0] == '1' ? PAM_PROMPT_ECHO_ON : PAM_PROMPT_ECHO_OFF, &resp, "%s", text);
        if (r != PAM_SUCCESS || !resp || strcmp(resp, answer) != 0) ok = 0;
        if (resp) { memset(resp, 0, strlen(resp)); free(resp); }
        memset(answer, 0, strlen(answer));
        free(text); free(answer);
        asked++;
        if (r != PAM_SUCCESS) break;   /* the client went away */
        rec = next;
    }
    free(buf);
    return asked && ok ? PAM_SUCCESS : PAM_AUTH_ERR;
}

PAM_EXTERN int pam_sm_setcred(pam_handle_t *pamh, int flags, int argc, const char **argv) {
    (void)pamh; (void)flags; (void)argc; (void)argv;
    return PAM_SUCCESS;
}
