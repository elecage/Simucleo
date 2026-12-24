/*
 * Posture coach: warns when your face stays too close to the screen.
 *
 *   D2/D3  HC-SR04 TRIG/ECHO, on top of the screen
 *   D5  green LED, D6 red LED, D8 passive buzzer
 *
 * Under 40 cm for 3 s is a warning. The median of five readings drops the
 * odd wrong echo.
 */
#include "kit.h"

#define TOO_CLOSE 40
#define PATIENCE_MS 3000

static float median5(void)
{
  float v[5];
  for (int i = 0; i < 5; i++)
  {
    float d = sonar_read();
    int j = i;
    for (; j > 0 && v[j - 1] > d; j--)
    {
      v[j] = v[j - 1];
    }
    v[j] = d;
    wait_ms(30);
  }
  return v[2];
}

int main(void)
{
  uint32_t close_since = 0, t = 0;
  bool warned = false;
  int warnings = 0;
  kit_init();
  sonar_init(D2, D3);
  pin_out(D5);
  pin_out(D6);
  printf("Posture coach: keep %d cm\r\n", TOO_CLOSE);
  while (1)
  {
    float d = median5();
    bool close = d > 0 && d < TOO_CLOSE;
    if (!close)
    {
      if (warned)
      {
        printf("good, %.0f cm\r\n", d);
      }
      close_since = millis();
      warned = false;
    }
    else if (!warned && millis() - close_since > PATIENCE_MS)
    {
      warned = true;
      printf("too close: %.0f cm (warning %d)\r\n", d, ++warnings);
      beep(D8, 880, 150);
    }
    pin_write(D5, !close);
    pin_write(D6, close);
    if (every(&t, 2000))
    {
      printf("%.0f cm\r\n", d);
    }
    __WFI(); /* sleep until the next interrupt */
  }
}
