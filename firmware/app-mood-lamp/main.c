/*
 * Mood lamp: a rotary encoder sets colour, brightness and pattern.
 *
 *   D7/D8  encoder CLK/DT (TIM1 in encoder mode), D4 its push button
 *   D5     NeoPixel ring, 12 LEDs (TIM3 + DMA)
 *
 * Press the knob to choose what turning changes: colour → brightness →
 * pattern (steady, breathing, candle, rainbow).
 */
#include "kit.h"

#define N 12

int main(void)
{
  static Button knob = {D4};
  static const char *const WHAT[] = {"colour", "brightness", "pattern"};
  static const char *const PATTERNS[] = {"steady", "breathing", "candle", "rainbow"};
  int value[3] = {4, 8, 0}, what = 0;
  kit_init();
  encoder_init(D7);
  pixels_init(N);
  int32_t last = 0;
  printf("Mood lamp: turning changes the %s\r\n", WHAT[what]);
  while (1)
  {
    if (button_pressed(&knob))
    {
      what = (what + 1) % 3;
      printf("turning changes the %s\r\n", WHAT[what]);
    }
    int32_t detent = encoder_count(D7) / 4;
    if (detent != last)
    {
      int limit[3] = {24, 11, 4}, d = (int)(detent - last);
      last = detent;
      value[what] = what == 1 ? (int)clampf((float)(value[1] + d), 0, 10) : ((value[what] + d) % limit[what] + limit[what]) % limit[what];
      if (what == 2)
      {
        printf("%s\r\n", PATTERNS[value[2]]);
      }
      else
      {
        printf("%s %d\r\n", WHAT[what], value[what]);
      }
    }
    float hue = (float)value[0] * 15, v = (float)(value[1] * value[1]) / 100, t = (float)millis() / 1000;
    for (int i = 0; i < N; i++)
    {
      switch (value[2])
      {
        case 0: pixels_set(i, hsv(hue, 1, v)); break;
        case 1: pixels_set(i, hsv(hue, 1, v * (0.55f - 0.45f * cosf(t * 1.6f)))); break;
        case 2: pixels_set(i, hsv(25 + (float)(rand() % 10), 1, v * (0.6f + (float)(rand() % 40) / 100))); break;
        default: pixels_set(i, hsv(fmodf(t * 60 + (float)i * 360 / N, 360), 1, v)); break;
      }
    }
    pixels_show();
    wait_ms(value[2] == 2 ? 60 : 20);
  }
}
