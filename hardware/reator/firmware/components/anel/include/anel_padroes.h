/*
 * Padrões do anel SK6812 RGBW, só o canal branco (ARQUITETURA.md, seção 7). Puro: calcula o brilho de cada LED; quem
 * escreve no anel é o driver (RMT), que também passa por anel_limitar(). Compila no PC para test/host.
 */
#pragma once
#include <stdint.h>
#include "estado.h"

#define ANEL_LEDS 24
/* Brilho travado: 25% de 255. Nenhuma animação passa disso (o PTC F1 é a segunda proteção, em hardware). */
#define ANEL_BRILHO_MAX 64
/* As ilhas do anel ficaram às 6 h na montagem: o LED físico 0 fica embaixo. Medir no teste pós-solda e ajustar. */
#ifndef ANEL_LED0_OFFSET
#define ANEL_LED0_OFFSET 12
#endif

/* Teto aplicado a qualquer valor que vá para o anel. */
uint8_t anel_limitar(int valor);
/* Índice físico do LED que está na posição lógica (0 = 12 h, sentido horário). */
uint8_t anel_fisico(uint8_t logico);
/*
 * Brilho (0..ANEL_BRILHO_MAX) do LED lógico `led` no instante t_ms do estado. envelope_255: volume da voz tocando
 * (0..255, RMS a cada 20 ms), usado só no estado falando.
 */
uint8_t anel_brilho(estado_t estado, uint8_t led, uint32_t t_ms, uint8_t envelope_255);
