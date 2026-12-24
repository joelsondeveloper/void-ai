#include "estado.h"

static void ir(maquina_t *m, estado_t e, uint32_t agora_ms) {
    m->estado = e;
    m->desde_ms = agora_ms;
}

static uint32_t decorrido(const maquina_t *m, uint32_t agora_ms) {
    return agora_ms - m->desde_ms; /* aritmética sem sinal: atravessa o estouro de 49 dias */
}

void estado_iniciar(maquina_t *m, uint32_t agora_ms) {
    m->estado = ESTADO_DORMINDO;
    m->desde_ms = agora_ms;
    m->acordado_ate_ms = agora_ms;
}

bool estado_sessao_acordada(const maquina_t *m, uint32_t agora_ms) {
    return (int32_t)(m->acordado_ate_ms - agora_ms) > 0;
}

bool estado_pode_enviar_audio(const maquina_t *m) {
    return m->estado == ESTADO_OUVINDO;
}

estado_t estado_evento(maquina_t *m, evento_t ev, uint32_t agora_ms) {
    switch (m->estado) {
    case ESTADO_REPOUSO:
        if (ev == EV_TOQUE || ev == EV_MOVIMENTO) ir(m, ESTADO_DORMINDO, agora_ms);
        break;
    case ESTADO_DORMINDO:
        if (ev == EV_WAKE_WORD || ev == EV_TOQUE || (ev == EV_FALA && estado_sessao_acordada(m, agora_ms))) {
            m->acordado_ate_ms = agora_ms + ESTADO_SESSAO_MS;
            ir(m, ESTADO_OUVINDO, agora_ms);
        } else if (ev == EV_OCIOSO) {
            ir(m, ESTADO_REPOUSO, agora_ms);
        }
        break;
    case ESTADO_OUVINDO:
        if (ev == EV_FIM_FRASE) ir(m, ESTADO_PENSANDO, agora_ms);
        else if (ev == EV_FRASE_VAZIA) ir(m, ESTADO_DORMINDO, agora_ms);
        else if (ev == EV_FALHA) ir(m, ESTADO_ERRO, agora_ms);
        else if (ev == EV_TICK && decorrido(m, agora_ms) >= ESTADO_FRASE_MAX_MS) ir(m, ESTADO_PENSANDO, agora_ms);
        break;
    case ESTADO_PENSANDO:
        if (ev == EV_RESPOSTA) ir(m, ESTADO_FALANDO, agora_ms);
        else if (ev == EV_FRASE_VAZIA) ir(m, ESTADO_DORMINDO, agora_ms);
        else if (ev == EV_FALHA || (ev == EV_TICK && decorrido(m, agora_ms) >= ESTADO_PENSANDO_MAX_MS)) ir(m, ESTADO_ERRO, agora_ms);
        else if (ev == EV_TOQUE) ir(m, ESTADO_DORMINDO, agora_ms); /* toque cancela: o app chama /stop */
        break;
    case ESTADO_FALANDO:
        if (ev == EV_FIM_VOZ) {
            m->acordado_ate_ms = agora_ms + ESTADO_SESSAO_MS;
            ir(m, ESTADO_DORMINDO, agora_ms);
        } else if (ev == EV_BARGE_IN || ev == EV_TOQUE) {
            /* A voz para na hora; a fala nova já é a próxima frase. */
            m->acordado_ate_ms = agora_ms + ESTADO_SESSAO_MS;
            ir(m, ESTADO_OUVINDO, agora_ms);
        } else if (ev == EV_FALHA) {
            ir(m, ESTADO_ERRO, agora_ms);
        }
        break;
    case ESTADO_ERRO:
        if (ev == EV_TICK && decorrido(m, agora_ms) >= ESTADO_ERRO_MS) ir(m, ESTADO_DORMINDO, agora_ms);
        else if (ev == EV_TOQUE) ir(m, ESTADO_DORMINDO, agora_ms);
        break;
    }
    return m->estado;
}

const char *estado_nome(estado_t e) {
    switch (e) {
    case ESTADO_DORMINDO: return "dormindo";
    case ESTADO_OUVINDO: return "ouvindo";
    case ESTADO_PENSANDO: return "pensando";
    case ESTADO_FALANDO: return "falando";
    case ESTADO_ERRO: return "erro";
    case ESTADO_REPOUSO: return "repouso";
    }
    return "?";
}
