/*
 * Kitchen scale with tare and a target weight.
 *
 *   D2/D3    HX711 SCK/DT (load cell)
 *   D15/D14  16×2 LCD 0x27
 *   D4  button to GND: tare (hold 1.5 s: calibrate with 500 g)
 *   D5  button to GND: g → ml of milk → ml of oil
 *   D8  passive buzzer: beeps when the console's "target 250" is reached
 */
#include "kit.h"

int main(void)
{
  static Button tare = {D4}, unit = {D5};
  static const struct { const char *name; float per_g; } UNITS[] = {{"g", 1}, {"ml milk", 0.971f}, {"ml oil", 1.087f}};
  float zero = 84210, counts_per_g = 420, value = 84210;
  int u = 0, target = 0;
  bool reached = false;
  int32_t raw;
  uint32_t t = 0;
  char line[24];
  kit_init();
  hx711_init(D2, D3);
  lcd_init();
  printf("Kitchen scale. Console: target <g>\r\n");
  while (1)
  {
    if (hx711_read(&raw))
    {
      /* Jump on a big change, average away the noise on a small one. */
      value = fabsf((float)raw - value) > 2000 ? (float)raw : value + ((float)raw - value) * 0.2f;
    }
    if (button_held(&tare, 1500))
    {
      counts_per_g = (value - zero) / 500;
      if (counts_per_g < 100)
      {
        counts_per_g = 420;
        printf("put 500 g on it first\r\n");
      }
      printf("calibrated: %.1f counts per gram\r\n", counts_per_g);
    }
    else if (button_pressed(&tare) && (value - zero) / counts_per_g < 450)
    {
      zero = value;
      printf("tare\r\n");
    }
    if (button_pressed(&unit))
    {
      u = (u + 1) % 3;
    }
    if (console_line(line, sizeof line) && sscanf(line, "target %d", &target) == 1)
    {
      printf("target %d g\r\n", target);
    }
    float g = (value - zero) / counts_per_g;
    if (target > 0 && g >= (float)target && !reached)
    {
      printf("reached: %.0f g\r\n", g);
      beep(D8, 2000, 300);
    }
    reached = target > 0 && g >= (float)target * (reached ? 0.95f : 1);
    if (every(&t, 200))
    {
      lcd_print(0, "%7ld %s", lroundf(g * UNITS[u].per_g), UNITS[u].name);
      if (target > 0)
      {
        lcd_print(1, "to go: %.0f g", clampf((float)target - g, 0, 9999));
      }
    }
    wait_ms(5);
  }
}
