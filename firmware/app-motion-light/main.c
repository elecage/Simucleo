/*
 * Entrance light: on when someone comes in the dark, off after 5 seconds.
 *
 *   D7  PIR sensor OUT
 *   A0  light sensor: 3V3 — 10 kΩ — A0 — LDR — GND (darker = higher)
 *   D6  LED, faded by PWM
 *
 * The light it makes itself would look like daylight, so the brightness is
 * only judged while the lamp is off.
 */
#include "kit.h"

#define DARK 2000
#define HOLD_MS 5000

int main(void)
{
  kit_init();
  pin_in(D7);
  pwm_init(D6, 1000);
  float level = 0;
  uint32_t last_motion = 0, report = 0;
  bool on = false;
  printf("Entrance light\r\n");
  while (1)
  {
    int light = adc_read(A0);
    bool motion = pin_read(D7);
    if (motion)
    {
      last_motion = millis();
    }
    if (!on && motion && light > DARK)
    {
      on = true;
      printf("on (motion, light value %d)\r\n", light);
    }
    if (on && millis() - last_motion > HOLD_MS)
    {
      on = false;
      printf("off\r\n");
    }
    level += clampf((on ? 1.0f : 0.0f) - level, -0.02f, 0.05f); /* fade */
    pwm_write(D6, level * level); /* squared: even steps for the eye */
    if (every(&report, 1000))
    {
      printf("light value %d (%s), motion %d\r\n", light, light > DARK ? "dark" : "bright", motion);
    }
    wait_ms(10);
  }
}
