/*
 * Smart plug: measures what the load draws, adds up the energy, and cuts
 * the power when the current is too high.
 *
 *   D15/D14  INA219 current sensor 0x40, SSD1306 OLED 0x3C
 *            5 V → VIN+, VIN− → relay COM, NO → fan
 *   D7  relay IN (low = on)
 *   D4  button to GND: on / off
 *
 * Console: "limit 80" sets the limit in mA, "on", "off", "reset".
 */
#include "kit.h"

int main(void)
{
  static Button btn = {D4};
  float volts = 0, ma = 0, limit = 200, mwh = 0;
  bool on = false, tripped = false;
  uint32_t t = 0, over_since = 0;
  char line[32];
  kit_init();
  pin_out(D7);
  pin_write(D7, 1);
  oled_init();
  printf("Smart plug: on, off, limit <mA>, reset\r\n");
  while (1)
  {
    bool want = on;
    if (button_pressed(&btn))
    {
      want = !on;
    }
    if (console_line(line, sizeof line))
    {
      if (!strcmp(line, "on")) want = true;
      else if (!strcmp(line, "off")) want = false;
      else if (!strcmp(line, "reset")) mwh = 0;
      else if (!strncmp(line, "limit ", 6)) limit = (float)atoi(line + 6);
      printf("limit %.0f mA\r\n", limit);
    }
    if (want != on)
    {
      on = want;
      tripped = false;
      printf("%s\r\n", on ? "on" : "off");
    }
    if (every(&t, 200))
    {
      ina219_read(&volts, &ma);
      mwh += volts * ma * 0.2f / 3600;
      /* Motors draw much more for a moment as they start: wait 0.5 s. */
      if (ma <= limit)
      {
        over_since = millis();
      }
      else if (on && millis() - over_since > 500)
      {
        on = false;
        tripped = true;
        printf("overload: %.0f mA, switched off\r\n", ma);
      }
      oled_clear();
      oled_text(0, 0, 2, "%5.0f mA", ma);
      oled_text(0, 20, 1, "%.2f V  %.0f mW", volts, volts * ma);
      oled_text(0, 34, 1, "%.3f mWh", mwh);
      oled_text(0, 50, 1, tripped ? "OVERLOAD" : on ? "on" : "off");
      oled_show();
      static int n;
      if (++n % 5 == 0)
      {
        printf("%.1f mA, %.2f V, %.3f mWh\r\n", ma, volts, mwh);
      }
    }
    pin_write(D7, !on);
    wait_ms(5);
  }
}
