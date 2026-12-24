/*
 * Humidifier control with a dew point warning.
 *
 *   D7  DHT22 DATA
 *   D10 relay IN (low = on) → humidifier (a 5 V fan here)
 *   D6  blue LED: on with the humidifier
 *   D15/D14  16×2 LCD 0x27
 *   A0  potentiometer: target 30–70 %
 *
 * On below target − 3 %, off above target + 3 %, and at least 3 s in each
 * state so the relay does not chatter.
 */
#include "kit.h"

int main(void)
{
  float c = 0, h = 0;
  bool on = false, valid = false;
  uint32_t t = 2000, changed = 0;
  kit_init();
  pin_out(D6);
  pin_out(D10);
  pin_write(D10, 1);
  lcd_init();
  printf("Humidifier\r\n");
  while (1)
  {
    int target = map_range(adc_read(A0), 0, 4095, 30, 70);
    if (every(&t, 2000))
    {
      if (dht22_read(D7, &c, &h))
      {
        valid = true;
      }
      else
      {
        printf("DHT22: no valid answer\r\n");
        valid = false;
      }
      /* Magnus formula: a wall colder than this gets wet. */
      float g = logf(h / 100) + 17.62f * c / (243.12f + c), dew = 243.12f * g / (17.62f - g);
      printf("%.1f C, %.0f%% (target %d%%), dew point %.1f C, %s\r\n", c, h, target, dew, on ? "on" : "off");
    }
    bool want = valid && (on ? h < (float)(target + 3) : h < (float)(target - 3));
    if (want != on && millis() - changed > 3000)
    {
      on = want;
      changed = millis();
      printf("humidifier %s\r\n", on ? "on" : "off");
    }
    pin_write(D10, !on);
    pin_write(D6, on);
    static uint32_t s;
    if (every(&s, 300))
    {
      lcd_print(0, "%.1fC  %.0f%%", c, h);
      lcd_print(1, "Target %d%% %s", target, on ? "ON" : "off");
    }
    wait_ms(20);
  }
}
