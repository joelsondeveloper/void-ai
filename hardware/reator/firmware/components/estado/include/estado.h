/*
 * Máquina de estados do reator (ARQUITETURA.md, seções 1, 5 e 7). Pura: sem FreeRTOS, sem hardware, compila no PC
 * para os testes de test/host. O app chama estado_evento() e lê o estado para a tela, o anel e o áudio.
 */
#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef enum {
    ESTADO_DORMINDO = 0, /* só o wake word escuta; nenhum áudio sai */
    ESTADO_OUVINDO,      /* gravando a frase (depois do "void", do toque ou dentro da sessão acordada) */
    ESTADO_PENSANDO,     /* frase enviada, esperando a resposta */
    ESTADO_FALANDO,      /* tocando a voz da resposta */
    ESTADO_ERRO,         /* offline, cota acabou, PC fora no modo privado: avisa e volta a dormir */
    ESTADO_REPOUSO,      /* light-sleep: wake word desligado, acorda só por toque ou movimento */
} estado_t;

typedef enum {
    EV_WAKE_WORD = 0,  /* microWakeWord disparou */
    EV_TOQUE,          /* toque na tela */
    EV_FALA,           /* VAD: começou fala (só abre frase dentro da sessão acordada) */
    EV_FIM_FRASE,      /* VAD: silêncio depois da fala */
    EV_FRASE_VAZIA,    /* nada para mandar (o STT não ouviu nada, ou frase curta demais) */
    EV_RESPOSTA,       /* a resposta chegou e a voz começou */
    EV_FIM_VOZ,        /* a voz terminou */
    EV_BARGE_IN,       /* fala confirmada (≥ 300 ms ou "void") com o VOID falando */
    EV_FALHA,          /* rede, cota, servidor, modo privado sem PC */
    EV_OCIOSO,         /* sem uso pelo tempo de repouso */
    EV_MOVIMENTO,      /* IMU */
    EV_TICK,           /* passagem do tempo, para os prazos */
} evento_t;

typedef struct {
    estado_t estado;
    uint32_t desde_ms;        /* quando entrou no estado atual */
    uint32_t acordado_ate_ms; /* sessão acordada: até aqui, uma fala nova não precisa de "void" */
} maquina_t;

/* Prazos (ms). A sessão acordada segue a janela de 5 min do VOID; os outros são tetos de segurança. */
#define ESTADO_SESSAO_MS      (5u * 60u * 1000u)
#define ESTADO_FRASE_MAX_MS   30000u  /* igual ao limite do servidor */
#define ESTADO_PENSANDO_MAX_MS 60000u
#define ESTADO_ERRO_MS        3000u

void estado_iniciar(maquina_t *m, uint32_t agora_ms);
estado_t estado_evento(maquina_t *m, evento_t ev, uint32_t agora_ms);

/* Condição 1 do Joelson: o áudio só sai do reator enquanto ele está ouvindo uma frase. */
bool estado_pode_enviar_audio(const maquina_t *m);
/* Durante a sessão acordada, o detector de voz abre a frase sem o "void". */
bool estado_sessao_acordada(const maquina_t *m, uint32_t agora_ms);
const char *estado_nome(estado_t e);
