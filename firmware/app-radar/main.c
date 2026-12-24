/*
 * Ultrasonic radar: a servo sweeps the sensor, the OLED draws the echoes.
 *
 *   D9     servo that carries the sensor
 *   D2/D3  HC-SR04 TRIG/ECHO
 *   D15/D14  SSD1306 OLED
 *   D8     passive buzzer: beeps for anything nearer than 30 cm
 */
#include "kit.h"

#define RANGE 100.0f /* cm at the edge of the picture */

int main(void)
{
  static float echo[37]; /* one every 5° */
  int i = 0, dir = 1;
  kit_init();
  servo_init(D9);
  sonar_init(D2, D3);
  oled_init();
  printf("angle,distance\r\n");
  while (1)
  {
    servo_write(D9, (float)i * 5);
    wait_ms(40);
    float d = sonar_read();
    echo[i] = d;
    printf("%d,%.0f\r\n", i * 5, d);
    tone(D8, d > 0 && d < 30 ? 1500 : 0);
    oled_clear();
    for (int a = 0; a <= 180; a += 3) /* rings at 50 and 100 cm */
    {
      float c = cosf((float)a * 0.01745f), s = sinf((float)a * 0.01745f);
      oled_pixel(64 + (int)(60 * c), 63 - (int)(60 * s), true);
      oled_pixel(64 + (int)(30 * c), 63 - (int)(30 * s), true);
    }
    for (int k = 0; k < 37; k++)
    {
      float a = (float)k * 5 * 0.01745f;
      if (echo[k] > 0 && echo[k] < RANGE)
      {
        float r = echo[k] / RANGE * 60;
        oled_rect(63 + (int)(r * cosf(a)), 62 - (int)(r * sinf(a)), 3, 3, true);
      }
    }
    float a = (float)i * 5 * 0.01745f;
    oled_line(64, 63, 64 + (int)(60 * cosf(a)), 63 - (int)(60 * sinf(a)));
    oled_text(0, 0, 1, d > 0 && d < 400 ? "%.0f cm" : "--", d);
    oled_show();
    i += dir;
    if (i == 0 || i == 36)
    {
      dir = -dir;
    }
  }
}
