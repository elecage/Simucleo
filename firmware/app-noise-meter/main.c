/*
 * Classroom noise light: a bar of LEDs like a traffic light, and a warning
 * when it stays loud.
 *
 *   A0  sound sensor AO (louder = higher)
 *   D5  NeoPixel strip, 8 LEDs
 *   D8  passive buzzer
 */
#include "kit.h"

#define N 8

int main(void)
{
  float level = 0, peak = 0, average = 0;
  uint32_t t = 0;
  bool warned = false;
  kit_init();
  pixels_init(N);
  printf("Noise light\r\n");
  while (1)
  {
    float v = clampf(adc_volts(A0) / 3.3f, 0, 1);
    level += (v - level) * (v > level ? 0.5f : 0.1f); /* up fast, down slowly */
    peak = level > peak ? level : peak - 0.003f;
    average += (v - average) * 0.01f; /* over some seconds */
    for (int i = 0; i < N; i++)
    {
      uint32_t c = i < 4 ? rgb(0, 0.5f, 0) : i < 6 ? rgb(0.5f, 0.35f, 0) : rgb(0.6f, 0, 0);
      bool lit = level * N > (float)i + 0.5f || (int)(peak * N) == i;
      pixels_set(i, lit ? c : 0);
    }
    pixels_show();
    if (average > 0.6f && !warned)
    {
      warned = true;
      printf("too loud: quiet, please\r\n");
      beep(D8, 600, 200);
    }
    if (average < 0.45f)
    {
      warned = false;
    }
    if (every(&t, 1000))
    {
      printf("now %.0f%%, average %.0f%%\r\n", level * 100, average * 100);
    }
    wait_ms(20);
  }
}
