/*
 * Servo tester: finds a servo's centre and limits, for building robots.
 *
 *   A0  potentiometer
 *   D9  servo
 *   D4  button to GND: manual → centre → sweep
 *   D15/D14  SSD1306 OLED: angle and pulse width
 */
#include "kit.h"

int main(void)
{
  static Button mode_btn = {D4};
  static const char *const MODES[] = {"MANUAL", "CENTRE", "SWEEP"};
  int mode = 0;
  float angle = 90;
  uint32_t t = 0, show = 0;
  kit_init();
  servo_init(D9);
  oled_init();
  printf("Servo tester\r\n");
  while (1)
  {
    if (button_pressed(&mode_btn))
    {
      mode = (mode + 1) % 3;
      printf("%s\r\n", MODES[mode]);
    }
    if (every(&t, 20))
    {
      float knob = (float)adc_read(A0) / 4095 * 180;
      angle = mode == 0 ? knob : mode == 1 ? 90 : 90 + 90 * sinf((float)millis() / 1000);
      servo_write(D9, angle);
    }
    if (every(&show, 100))
    {
      float us = 500 + angle * 2000 / 180;
      oled_clear();
      oled_text(0, 0, 1, "%s", MODES[mode]);
      oled_text(0, 16, 2, "%.0f deg", angle);
      oled_text(0, 38, 1, "%.0f us", us);
      oled_bar(0, 52, 128, 10, angle / 180);
      oled_show();
      static int n;
      if (++n % 5 == 0)
      {
        printf("%.0f deg, %.0f us\r\n", angle, us);
      }
    }
    wait_ms(2);
  }
}
