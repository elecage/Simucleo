/*
 * Small smart farm: soil, light and air handled side by side.
 *
 *   A0       plant pot: soil sensor AO; D7 relay IN → its pump
 *   D15/D14  BH1750 (light), AHT20 (air), 16×2 LCD 0x27
 *   D6       grow light LED (PWM)
 *   D10      relay IN → fan
 *
 * Each task keeps its own time (every()), so none waits for another. The
 * console prints one line of CSV a second, ready for the plotter.
 */
#include "kit.h"

int main(void)
{
  float soil = 50, lux = 0, c = 0, h = 0, grow = 0;
  bool fan = false;
  uint32_t t_soil = 0, t_light = 0, t_air = 0, t_show = 0, pump_until = 0;
  int page = 0;
  kit_init();
  pin_out(D7);
  pin_out(D10);
  pin_write(D7, 1);
  pin_write(D10, 1);
  pwm_init(D6, 1000);
  lcd_init();
  printf("soil,lux,grow,celsius,humidity\r\n");
  while (1)
  {
    if (every(&t_soil, 3000)) /* water for half a second at a time */
    {
      soil = clampf((2.8f - adc_volts(A0)) / 1.6f * 100, 0, 100);
      if (soil < 45)
      {
        pump_until = millis() + 500 + (uint32_t)(45 - soil) * 30;
      }
    }
    pin_write(D7, millis() >= pump_until);
    if (every(&t_light, 200)) /* the lamp fills up to 1000 lx */
    {
      bh1750_read(&lux);
      grow += clampf(clampf((1000 - lux) / 1000, 0, 1) - grow, -0.05f, 0.05f);
      pwm_write(D6, grow);
    }
    if (every(&t_air, 1000))
    {
      aht20_read(&c, &h);
      fan = fan ? c > 26 || h > 75 : c > 28 || h > 80;
      pin_write(D10, !fan);
      printf("%.0f,%.0f,%.0f,%.1f,%.0f\r\n", soil, lux, grow * 100, c, h);
    }
    if (every(&t_show, 2000))
    {
      page = !page;
      if (page)
      {
        lcd_print(0, "Soil %.0f%%%s", soil, millis() < pump_until ? " pump" : "");
        lcd_print(1, "Light %.0f lx", lux);
      }
      else
      {
        lcd_print(0, "Air %.1fC %.0f%%", c, h);
        lcd_print(1, "Fan %s", fan ? "on" : "off");
      }
    }
    wait_ms(10);
  }
}
