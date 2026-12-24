/*
 * Reator VOID: ponto de entrada. Etapa F4 (esqueleto): máquina de estados e padrões do anel ligados a um laço de
 * 20 ms, e a confirmação do OTA só depois do autoteste (ARQUITETURA.md, seção 6). Os drivers (tela, codec, anel,
 * Wi-Fi) entram na F5; até lá o autoteste não confirma nada e o laço só registra os estados.
 */
#include <stdbool.h>
#include "anel_padroes.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "estado.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "reator";

static uint32_t agora_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

/* F5–F7 preenchem: tela, áudio, anel, Wi-Fi e um hello no backend com TLS. Até lá, falha de propósito. */
static bool autoteste(void) { return false; }

static void confirmar_ota(void) {
    const esp_partition_t *rodando = esp_ota_get_running_partition();
    esp_ota_img_states_t estado_img;
    if (esp_ota_get_state_partition(rodando, &estado_img) != ESP_OK || estado_img != ESP_OTA_IMG_PENDING_VERIFY) return;
    if (autoteste()) {
        ESP_LOGI(TAG, "autoteste ok: versão confirmada");
        esp_ota_mark_app_valid_cancel_rollback();
    } else {
        ESP_LOGE(TAG, "autoteste falhou: voltando à versão anterior");
        esp_ota_mark_app_invalid_rollback_and_reboot();
    }
}

void app_main(void) {
    confirmar_ota();
    maquina_t m;
    estado_iniciar(&m, agora_ms());
    estado_t anterior = m.estado;
    for (;;) {
        estado_evento(&m, EV_TICK, agora_ms());
        if (m.estado != anterior) {
            ESP_LOGI(TAG, "estado: %s", estado_nome(m.estado));
            anterior = m.estado;
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}
