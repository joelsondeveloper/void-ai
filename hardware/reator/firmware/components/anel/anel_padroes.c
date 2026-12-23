#include "anel_padroes.h"

/* Porcentagem de 255 (o mesmo número que a ARQUITETURA usa). */
#define PCT(p) ((255 * (p) + 50) / 100)

uint8_t anel_limitar(int valor) {
    if (valor <= 0) return 0;
    if (valor >= ANEL_BRILHO_MAX) return ANEL_BRILHO_MAX;
    return (uint8_t)valor;
}

uint8_t anel_fisico(uint8_t logico) {
    return (uint8_t)((logico % ANEL_LEDS + ANEL_LED0_OFFSET) % ANEL_LEDS);
}

/* Onda triangular 0..1000 com período periodo_ms: sem ponto flutuante nem tabela. */
static int triangulo(uint32_t t_ms, uint32_t periodo_ms) {
    uint32_t fase = t_ms % periodo_ms;
    uint32_t meio = periodo_ms / 2;
    return (int)(fase < meio ? fase * 1000u / meio : (periodo_ms - fase) * 1000u / meio);
}

static int entre(int minimo, int maximo, int mil) {
    return minimo + (maximo - minimo) * mil / 1000;
}

uint8_t anel_brilho(estado_t estado, uint8_t led, uint32_t t_ms, uint8_t envelope_255) {
    led %= ANEL_LEDS;
    switch (estado) {
    case ESTADO_DORMINDO: /* respiração de 4 s entre 2% e 10% */
        return anel_limitar(entre(PCT(2), PCT(10), triangulo(t_ms, 4000)));
    case ESTADO_OUVINDO: { /* cometa: 1 volta por segundo, cauda de 6 LEDs */
        uint32_t cabeca = (t_ms % 1000u) * ANEL_LEDS / 1000u;
        uint32_t atras = (cabeca + ANEL_LEDS - led) % ANEL_LEDS;
        if (atras >= 6) return anel_limitar(PCT(2));
        return anel_limitar(PCT(25) - (int)atras * (PCT(25) - PCT(2)) / 6);
    }
    case ESTADO_PENSANDO: /* pulso de 1 Hz entre 10% e 25% */
        return anel_limitar(entre(PCT(10), PCT(25), triangulo(t_ms, 1000)));
    case ESTADO_FALANDO: /* segue a voz: piso de 5%, teto de 25% */
        return anel_limitar(entre(PCT(5), PCT(25), envelope_255 * 1000 / 255));
    case ESTADO_ERRO: { /* duas piscadas curtas (150 ms) e apagado */
        uint32_t fase = t_ms % 2000u;
        return (fase < 150u || (fase >= 300u && fase < 450u)) ? anel_limitar(PCT(20)) : 0;
    }
    case ESTADO_REPOUSO:
        return 0;
    }
    return 0;
}
