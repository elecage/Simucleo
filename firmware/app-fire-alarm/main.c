/*
 * Fire alarm: a flame AND heat, or a flame that lasts, raise the alarm, so
 * a match or a sunbeam does not.
 *
 *   D2  flame sensor DO (low = flame), A1 its AO
 *   A0  TMP36 temperature (0.5 V + 10 mV/°C)
 *   D6  red LED, D8 passive buzzer
 *   B1  silences it once the fire is out
 */
#include "kit.h"

int main(void)
{
  static Button b1 = {BUTTON};
  bool alarm = false;
  uint32_t flame_since = 0, t = 0;
  kit_init();
  pin_in(D2);
  pin_out(D6);
  printf("Fire alarm ready\r\n");
  while (1)
  {
    float celsius = (adc_volts(A0) - 0.5f) * 100;
    bool flame = !pin_read(D2);
    if (!flame)
    {
      flame_since = millis();
    }
    uint32_t lasting = millis() - flame_since;
    if (!alarm && flame && (celsius > 50 || lasting > 3000))
    {
      alarm = true;
      printf("FIRE! flame for %lu ms, %.1f C\r\n", (unsigned long)lasting, celsius);
    }
    if (button_pressed(&b1))
    {
      printf(flame ? "still burning\r\n" : "alarm off\r\n");
      alarm = alarm && flame;
    }
    pin_write(D6, alarm || (flame && millis() / 100 % 2));
    tone(D8, alarm && millis() % 600 < 400 ? 2700 : 0);
    if (every(&t, 1000))
    {
      printf("%.1f C, flame %d%%\r\n", celsius, 100 - adc_read(A1) * 100 / 4095);
    }
    wait_ms(10);
  }
}
