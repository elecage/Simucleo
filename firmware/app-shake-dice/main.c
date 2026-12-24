/*
 * Shake the board to roll two dice.
 *
 *   D15/D14  MPU-6050 motion sensor 0x68, SSD1306 OLED
 *   D8  passive buzzer
 *
 * A shake is an acceleration far from the 1 g of rest. Tilt the sensor
 * quickly, or press B1.
 */
#include "kit.h"

static void die(int x, int n)
{
  /* Which of the 7 dots each number shows. */
  static const uint8_t DOTS[7] = {0, 0x08, 0x22, 0x2A, 0x63, 0x6B, 0x77};
  static const uint8_t AT[7][2] = {{0, 0}, {0, 2}, {0, 1}, {1, 1}, {2, 1}, {2, 0}, {2, 2}};
  oled_rect(x, 12, 44, 44, false);
  for (int i = 0; i < 7; i++)
  {
    if (DOTS[n] >> i & 1)
    {
      oled_rect(x + 6 + AT[i][0] * 13, 18 + AT[i][1] * 13, 7, 7, true);
    }
  }
}

static void show(int a, int b)
{
  oled_clear();
  oled_text(0, 0, 1, "Total %d", a + b);
  die(14, a);
  die(70, b);
  oled_show();
}

int main(void)
{
  static Button b1 = {BUTTON};
  Motion m = {0}, last = {0};
  kit_init();
  oled_init();
  mpu_init();
  mpu_read(&last);
  show(1, 1);
  printf("Shake to roll\r\n");
  while (1)
  {
    mpu_read(&m);
    /* Compare with a moment ago: a quick turn counts too. */
    float jerk = fabsf(m.ax - last.ax) + fabsf(m.ay - last.ay) + fabsf(m.az - last.az);
    last = m;
    if (jerk > 0.3f || button_pressed(&b1))
    {
      srand(micros());
      int a = 1, b = 1;
      for (int i = 0; i < 12; i++) /* rolls slower and slower */
      {
        a = 1 + rand() % 6;
        b = 1 + rand() % 6;
        show(a, b);
        beep(D8, 1200, 5);
        wait_ms((uint32_t)(20 + i * i));
      }
      printf("%d + %d = %d%s\r\n", a, b, a + b, a == b ? "  double!" : "");
      mpu_read(&last);
    }
    wait_ms(30);
  }
}
