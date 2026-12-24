/*
 * Spirit level: a bubble and the angle, with a tone when it is level.
 *
 *   D15/D14  MPU-6050 0x68, SSD1306 OLED
 *   D8  passive buzzer
 *   B1  makes the present position the zero
 *
 * A complementary filter joins the gyroscope (fast) and gravity (steady).
 */
#include "kit.h"

int main(void)
{
  static Button zero = {BUTTON};
  Motion m = {0};
  float roll = 0, pitch = 0, roll0 = 0, pitch0 = 0;
  uint32_t last, t = 0;
  bool was_level = true;
  kit_init();
  oled_init();
  mpu_init();
  if (mpu_read(&m))
  {
    roll = m.roll;
    pitch = m.pitch;
  }
  last = micros();
  printf("Spirit level: B1 sets zero\r\n");
  while (1)
  {
    mpu_read(&m);
    float dt = (float)(micros() - last) / 1e6f;
    last = micros();
    roll = 0.96f * (roll + m.gx * dt) + 0.04f * m.roll;
    pitch = 0.96f * (pitch + m.gy * dt) + 0.04f * m.pitch;
    if (button_pressed(&zero))
    {
      roll0 = roll;
      pitch0 = pitch;
      printf("zero set\r\n");
    }
    float r = roll - roll0, p = pitch - pitch0;
    bool level = fabsf(r) < 0.5f && fabsf(p) < 0.5f;
    if (level && !was_level)
    {
      printf("level\r\n");
      beep(D8, 2000, 60);
    }
    was_level = level;
    if (every(&t, 100))
    {
      int x = 32 + (int)clampf(r * 1.5f, -26, 26), y = 32 + (int)clampf(p * 1.5f, -26, 26);
      oled_clear();
      oled_rect(0, 0, 64, 64, false);
      oled_line(32, 2, 32, 61);
      oled_line(2, 32, 61, 32);
      oled_rect(x - 5, y - 5, 11, 11, true);
      oled_text(72, 8, 1, "X %5.1f", r);
      oled_text(72, 24, 1, "Y %5.1f", p);
      oled_text(72, 48, 1, level ? "LEVEL" : "");
      oled_show();
      static int n;
      if (++n % 10 == 0)
      {
        printf("x %.1f, y %.1f\r\n", r, p);
      }
    }
    wait_ms(5);
  }
}
