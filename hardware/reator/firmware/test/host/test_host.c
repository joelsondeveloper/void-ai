/*
 * Testes no PC (F4), sem placa e sem ESP-IDF: a máquina de estados e os padrões do anel.
 *   cc -std=c11 -Wall -Wextra -Werror -I../../components/estado/include -I../../components/anel/include \
 *      test_host.c ../../components/estado/estado.c ../../components/anel/anel_padroes.c -o test_host && ./test_host
 */
#include <stdio.h>
#include <stdlib.h>
#include "anel_padroes.h"
#include "estado.h"

static int falhas = 0;
#define CHECA(cond) do { if (!(cond)) { printf("FALHOU %s:%d: %s\n", __FILE__, __LINE__, #cond); falhas++; } } while (0)

static void audio_so_sai_ouvindo(void) {
    maquina_t m;
    estado_iniciar(&m, 1000);
    CHECA(m.estado == ESTADO_DORMINDO && !estado_pode_enviar_audio(&m));
    /* Dormindo, fala sem "void" fora da sessão não abre frase. */
    CHECA(estado_evento(&m, EV_FALA, 2000) == ESTADO_DORMINDO);
    CHECA(estado_evento(&m, EV_WAKE_WORD, 3000) == ESTADO_OUVINDO && estado_pode_enviar_audio(&m));
    CHECA(estado_evento(&m, EV_FIM_FRASE, 6000) == ESTADO_PENSANDO && !estado_pode_enviar_audio(&m));
    CHECA(estado_evento(&m, EV_RESPOSTA, 7000) == ESTADO_FALANDO && !estado_pode_enviar_audio(&m));
    CHECA(estado_evento(&m, EV_FIM_VOZ, 9000) == ESTADO_DORMINDO && !estado_pode_enviar_audio(&m));
    /* Dentro da sessão acordada, a fala abre a frase sem o "void"; depois de 5 min, não. */
    CHECA(estado_evento(&m, EV_FALA, 10000) == ESTADO_OUVINDO);
    estado_evento(&m, EV_FRASE_VAZIA, 11000);
    /* Abrir a frase renovou a sessão (10 s); depois de 5 min sem nada, a fala sozinha não abre mais. */
    CHECA(estado_evento(&m, EV_FALA, 10000 + ESTADO_SESSAO_MS) == ESTADO_DORMINDO);
}

static void barge_in_e_prazos(void) {
    maquina_t m;
    estado_iniciar(&m, 0);
    estado_evento(&m, EV_TOQUE, 10);
    estado_evento(&m, EV_FIM_FRASE, 20);
    estado_evento(&m, EV_RESPOSTA, 30);
    CHECA(estado_evento(&m, EV_BARGE_IN, 40) == ESTADO_OUVINDO);
    /* Frase que não acaba: no teto de 30 s vai para pensando. */
    CHECA(estado_evento(&m, EV_TICK, 40 + ESTADO_FRASE_MAX_MS - 1) == ESTADO_OUVINDO);
    CHECA(estado_evento(&m, EV_TICK, 40 + ESTADO_FRASE_MAX_MS) == ESTADO_PENSANDO);
    /* Resposta que não chega vira erro, e o erro volta a dormir sozinho. */
    uint32_t t = 40 + ESTADO_FRASE_MAX_MS;
    CHECA(estado_evento(&m, EV_TICK, t + ESTADO_PENSANDO_MAX_MS) == ESTADO_ERRO);
    CHECA(estado_evento(&m, EV_TICK, t + ESTADO_PENSANDO_MAX_MS + ESTADO_ERRO_MS) == ESTADO_DORMINDO);
    /* Repouso: o wake word não acorda; toque e movimento acordam. */
    estado_evento(&m, EV_OCIOSO, t + 999999);
    CHECA(m.estado == ESTADO_REPOUSO);
    CHECA(estado_evento(&m, EV_WAKE_WORD, t + 1000000) == ESTADO_REPOUSO);
    CHECA(estado_evento(&m, EV_MOVIMENTO, t + 1000001) == ESTADO_DORMINDO);
    /* O relógio de 32 bits estoura em 49 dias: os prazos continuam certos. */
    estado_iniciar(&m, 0xFFFFFF00u);
    estado_evento(&m, EV_TOQUE, 0xFFFFFF00u);
    CHECA(estado_evento(&m, EV_TICK, 0x100u) == ESTADO_OUVINDO);
    CHECA(estado_sessao_acordada(&m, 0x100u));
}

static void anel_nunca_passa_do_teto(void) {
    const estado_t todos[] = { ESTADO_DORMINDO, ESTADO_OUVINDO, ESTADO_PENSANDO, ESTADO_FALANDO, ESTADO_ERRO, ESTADO_REPOUSO };
    int maximo = 0;
    for (unsigned e = 0; e < sizeof todos / sizeof todos[0]; e++)
        for (uint32_t t = 0; t < 8000; t += 7)
            for (uint8_t led = 0; led < ANEL_LEDS; led++)
                for (int env = 0; env <= 255; env += 51) {
                    int b = anel_brilho(todos[e], led, t, (uint8_t)env);
                    if (b > maximo) maximo = b;
                }
    CHECA(maximo == ANEL_BRILHO_MAX);
    CHECA(anel_limitar(255) == ANEL_BRILHO_MAX && anel_limitar(-5) == 0 && anel_limitar(30) == 30);
    CHECA(anel_brilho(ESTADO_REPOUSO, 3, 1234, 255) == 0);
}

static void ritmos(void) {
    /* Dormindo: respiração de 4 s, entre ~2% (5) e ~10% (26). */
    CHECA(anel_brilho(ESTADO_DORMINDO, 0, 0, 0) == 5);
    CHECA(anel_brilho(ESTADO_DORMINDO, 0, 2000, 0) == 26);
    CHECA(anel_brilho(ESTADO_DORMINDO, 0, 4000, 0) == 5);
    /* Pensando: 1 Hz entre 10% (26) e 25% (64). */
    CHECA(anel_brilho(ESTADO_PENSANDO, 9, 500, 0) == 64 && anel_brilho(ESTADO_PENSANDO, 9, 1000, 0) == 26);
    /* Ouvindo: a cabeça do cometa anda 1 volta por segundo. */
    CHECA(anel_brilho(ESTADO_OUVINDO, 0, 0, 0) == 64);
    CHECA(anel_brilho(ESTADO_OUVINDO, 12, 500, 0) == 64 && anel_brilho(ESTADO_OUVINDO, 0, 500, 0) < 64);
    /* Falando: segue o volume. */
    CHECA(anel_brilho(ESTADO_FALANDO, 0, 0, 0) < anel_brilho(ESTADO_FALANDO, 0, 0, 200));
    /* LED 0 lógico (12 h) com as ilhas às 6 h. */
    CHECA(anel_fisico(0) == ANEL_LED0_OFFSET % ANEL_LEDS && anel_fisico(ANEL_LEDS - 1) == (ANEL_LED0_OFFSET + 23) % ANEL_LEDS);
}

int main(void) {
    audio_so_sai_ouvindo();
    barge_in_e_prazos();
    anel_nunca_passa_do_teto();
    ritmos();
    if (falhas) { printf("%d falha(s)\n", falhas); return EXIT_FAILURE; }
    printf("ok: estado e anel\n");
    return EXIT_SUCCESS;
}
