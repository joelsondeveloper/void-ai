// Teste pós-solda do Reator VOID
// Placa: Waveshare ESP32-S3-Touch-AMOLED-1.75C
// Confere: anel SK6812 RGBW no GPIO17, MOSFET do anel no GPIO18,
// bateria e carregamento pelo pogo (lidos no AXP2101 pelo I2C 15/14).
//
// Arduino IDE 2:
//   Placa: "ESP32S3 Dev Module"   USB CDC On Boot: "Enabled"
//   Bibliotecas: "Adafruit NeoPixel" e "XPowersLib"
//   Monitor serial em 115200. Envie as letras do menu para repetir os testes.

#include <Adafruit_NeoPixel.h>
#include <Wire.h>
#define XPOWERS_CHIP_AXP2101
#include <XPowersLib.h>

const int PIN_DADO = 17;      // TP13 -> R3 330 ohms -> DIN do anel
const int PIN_MOSFET = 18;    // TP14 -> gate do Q2 (HIGH = anel ligado)
const int PIN_SDA = 15;       // I2C interno (touch, IMU, AXP2101)
const int PIN_SCL = 14;
const int NUM_LEDS = 24;
const uint8_t BRILHO_MAX = 64;  // ~25%: segura o consumo do anel em ~120 mA

// Plano A: SK6812 RGBW (branco de verdade). Plano B: WS2812B RGB, comente a linha abaixo.
#define ANEL_RGBW
#ifdef ANEL_RGBW
Adafruit_NeoPixel anel(NUM_LEDS, PIN_DADO, NEO_GRBW + NEO_KHZ800);
#else
Adafruit_NeoPixel anel(NUM_LEDS, PIN_DADO, NEO_GRB + NEO_KHZ800);
#endif
XPowersPMU pmu;
bool pmuOk = false;
bool anelLigado = false;
void menu();

void ligarAnel() {
  digitalWrite(PIN_MOSFET, HIGH);
  delay(15);                   // R4+C2 atrasam o gate ~1 ms; espera o anel ter energia antes dos dados
  anel.clear();
  anel.show();
  anelLigado = true;
}

void desligarAnel() {
  anel.clear();
  anel.show();                 // termina com o dado em 0 (sem "alimentar" o anel pelo DIN)
  digitalWrite(PIN_DADO, LOW);
  digitalWrite(PIN_MOSFET, LOW);
  anelLigado = false;
}

// Branco no plano B = R+G+B juntos (mais azulado e gasta ~3x mais pelo mesmo brilho).
void pixel(int i, uint8_t r, uint8_t g, uint8_t b, uint8_t w) {
#ifdef ANEL_RGBW
  anel.setPixelColor(i, r, g, b, w);
#else
  anel.setPixelColor(i, max(r, w), max(g, w), max(b, w));
#endif
}

void preencher(uint8_t r, uint8_t g, uint8_t b, uint8_t w) {
  for (int i = 0; i < NUM_LEDS; i++) pixel(i, r, g, b, w);
  anel.show();
}

void energia() {
  if (!pmuOk) { Serial.println("  AXP2101 não respondeu: não dá pra ler bateria/carregamento."); return; }
  Serial.printf("  Bateria: %s, %u mV, %d%%\n",
                pmu.isBatteryConnect() ? "conectada" : "NÃO detectada",
                pmu.getBattVoltage(), pmu.getBatteryPercent());
  Serial.printf("  VBUS (pogo/USB): %s, %u mV | Carregando: %s\n",
                pmu.isVbusIn() ? "presente" : "ausente",
                pmu.getVbusVoltage(), pmu.isCharging() ? "sim" : "não");
  // Sem energia no anel com o MOSFET ligado? Pode ser o PTC F1 desarmado: desligue, espere 1 min e teste de novo.
  if (pmu.isBatteryConnect() && pmu.getBattVoltage() < 3500)
    Serial.println("  ATENÇÃO: bateria abaixo de 3,5 V, o anel pode falhar. Carregue antes de testar.");
}

bool perguntar(const char *pergunta) {
  Serial.printf("%s (s/n) ", pergunta);
  while (true) {
    if (Serial.available()) {
      char c = tolower(Serial.read());
      if (c == 's' || c == 'n') { Serial.println(c); return c == 's'; }
    }
    delay(10);
  }
}

int falhas = 0;
void resultado(bool ok, const char *dica) {
  if (ok) Serial.println("  OK");
  else { falhas++; Serial.printf("  FALHOU: %s\n", dica); }
}

void testeDesligado() {
  Serial.println("\n[1/5] MOSFET desligado: o anel tem que estar TODO apagado.");
  desligarAnel();
  delay(500);
  resultado(perguntar("O anel está todo apagado?"),
            "Q1 conduz sem comando. Confira R1 (10k entre BAT+ e gate do Q1) e se Q1/Q2 estão com os pinos certos.");
}

void testeUmPorUm() {
  Serial.println("\n[2/5] Liga o anel e acende um LED por vez, em branco.");
  Serial.println("  Repare: começa no LED 0 e devem acender os 24, sempre no mesmo sentido.");
  ligarAnel();
  for (int i = 0; i < NUM_LEDS; i++) {
    anel.clear();
    pixel(i, 0, 0, 0, BRILHO_MAX);
    anel.show();
    delay(150);
  }
  pixel(0, 0, 0, 0, BRILHO_MAX);  // deixa o LED 0 aceso pra você marcar a posição
  anel.show();
  Serial.println("  Anote quantas posições o LED 0 está, no sentido em que eles acenderam, a partir da seta das 12 h.");
  Serial.println("  Como as ilhas do anel ficam na metade de baixo, o firmware final compensa isso (LED0_OFFSET).");
  resultado(perguntar("Acenderam os 24, um de cada vez? (o LED 0 ficou aceso: marque a posição dele)"),
            "Nenhum acendeu: dado (17 -> R3 -> DIN), GND comum ou VCC do anel. Só alguns: LED com defeito ou solda ruim entre eles.");
}

void testeCores() {
  Serial.println("\n[3/5] Canais: vermelho, verde, azul e branco, 2 s cada.");
  const char *nomes[] = {"vermelho", "verde", "azul", "branco"};
  uint8_t v = BRILHO_MAX / 2;
  preencher(v, 0, 0, 0); Serial.printf("  agora: %s\n", nomes[0]); delay(2000);
  preencher(0, v, 0, 0); Serial.printf("  agora: %s\n", nomes[1]); delay(2000);
  preencher(0, 0, v, 0); Serial.printf("  agora: %s\n", nomes[2]); delay(2000);
  preencher(0, 0, 0, v); Serial.printf("  agora: %s\n", nomes[3]); delay(2000);
  resultado(perguntar("As cores bateram com o texto, nessa ordem?"),
            "Ordem de cor diferente: troque NEO_GRBW por NEO_RGBW (ou NEO_GRB por NEO_RGB no plano B). Se piscar colorido e aleatório, o tipo do anel não bate com o #define ANEL_RGBW.");
}

void testeCorte() {
  Serial.println("\n[4/5] Corte pelo MOSFET: anel branco, depois o GPIO18 desliga a energia.");
  preencher(0, 0, 0, BRILHO_MAX);
  delay(1500);
  digitalWrite(PIN_DADO, LOW);
  digitalWrite(PIN_MOSFET, LOW);
  anelLigado = false;
  Serial.println("  Cortei a energia.");
  delay(2000);
  bool apagou = perguntar("O anel apagou por completo (nenhum LED com brilho fraco)?");
  ligarAnel();
  preencher(0, 0, 0, BRILHO_MAX);
  Serial.println("  Religuei e mandei branco de novo.");
  bool voltou = perguntar("O anel voltou a acender?");
  resultado(apagou && voltou,
            apagou ? "Não religou: Q2 (gate no 18, source no GND) ou R2." : "Brilho fraco com energia cortada: Q1 não corta. Confira Q1 e R1.");
  desligarAnel();
}

void testeEnergia() {
  Serial.println("\n[5/5] Bateria e carregamento.");
  Serial.println("  Tire o cabo USB e ponha o reator na base (pogo). Aguardando 5 s...");
  delay(5000);
  energia();
  if (!pmuOk) { falhas++; return; }
  resultado(pmu.isVbusIn() && pmu.isCharging(),
            "Sem VBUS pelo pogo: confira o diodo D1 (faixa pro lado da placa), o + e o − do pogo e o módulo USB-C da base. "
            "Com bateria cheia, 'Carregando: não' é normal: teste de novo com ela abaixo de 4,0 V.");
}

void rodarTudo() {
  falhas = 0;
  testeDesligado();
  testeUmPorUm();
  testeCores();
  testeCorte();
  testeEnergia();
  Serial.printf("\n=== Fim: %d falha(s). %s ===\n", falhas,
                falhas == 0 ? "Pode fechar o case." : "Não feche o case ainda.");
  menu();
}

void respirar() {
  Serial.println("Respiração por 10 s (como no estado 'dormindo').");
  if (!anelLigado) ligarAnel();
  unsigned long t0 = millis();
  while (millis() - t0 < 10000) {
    float f = (1 - cos((millis() - t0) / 4000.0 * 2 * PI)) / 2;  // ciclo de 4 s
    preencher(0, 0, 0, (uint8_t)(f * BRILHO_MAX));
    delay(20);
  }
  desligarAnel();
}

void menu() {
  Serial.println("\nMenu: t = todos os testes | l = liga anel | d = desliga | b = respiração | e = energia");
}

void setup() {
  pinMode(PIN_MOSFET, OUTPUT);
  digitalWrite(PIN_MOSFET, LOW);   // anel desligado desde o boot
  pinMode(PIN_DADO, OUTPUT);
  digitalWrite(PIN_DADO, LOW);
  anel.begin();
  anel.setBrightness(255);         // o limite fica no BRILHO_MAX de cada cor

  Serial.begin(115200);
  unsigned long t0 = millis();
  while (!Serial && millis() - t0 < 4000) delay(10);
  Serial.println("\nReator VOID: teste pós-solda");

  pmuOk = pmu.begin(Wire, AXP2101_SLAVE_ADDRESS, PIN_SDA, PIN_SCL);
  if (pmuOk) {
    pmu.enableBattDetection();
    pmu.enableBattVoltageMeasure();
    pmu.enableVbusVoltageMeasure();
  }
  energia();
  Serial.println("Envie 't' para começar os testes.");
  menu();
}

void loop() {
  if (!Serial.available()) { delay(10); return; }
  char c = tolower(Serial.read());
  switch (c) {
    case 't': rodarTudo(); break;
    case 'l': ligarAnel(); preencher(0, 0, 0, BRILHO_MAX); Serial.println("Anel ligado (branco 25%)."); break;
    case 'd': desligarAnel(); Serial.println("Anel desligado pelo MOSFET."); break;
    case 'b': respirar(); break;
    case 'e': energia(); break;
    default: break;
  }
}
