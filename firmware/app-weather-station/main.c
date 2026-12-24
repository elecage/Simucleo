/*
 * Room weather station: three pages on an OLED, with a comfort rating.
 *
 *   D15/D14  AHT20 (temperature, humidity), BH1750 (light), OLED
 *   D4  button to GND: next page (values → comfort → history)
 */
#include "kit.h"

#define HISTORY 120

int main(void)
{
  static Button next = {D4};
  static float history[HISTORY];
  int page = 0, n = 0;
  float c = 0, h = 0, lux = 0;
  uint32_t t = 0;
  kit_init();
  oled_init();
  printf("Weather station\r\n");
  while (1)
  {
    bool turned = button_pressed(&next);
    if (turned)
    {
      page = (page + 1) % 3;
      printf("page %d\r\n", page + 1);
    }
    if (every(&t, 1000) || turned)
    {
      aht20_read(&c, &h);
      bh1750_read(&lux);
      history[n++ % HISTORY] = c;
      /* Discomfort index: 68 and below is comfortable for everyone. */
      float f = 1.8f * c + 32, di = f - 0.55f * (1 - h / 100) * (f - 58);
      const char *feel = di < 68 ? "comfortable" : di < 75 ? "a bit warm" : di < 80 ? "sticky" : "too hot";
      printf("%.1f C, %.0f%%, %.0f lx, index %.0f: %s\r\n", c, h, lux, di, feel);
      oled_clear();
      if (page == 0)
      {
        oled_text(0, 0, 2, "%.1f C", c);
        oled_text(0, 22, 2, "%.0f %%", h);
        oled_text(0, 44, 2, "%.0f lx", lux);
      }
      else if (page == 1)
      {
        oled_text(0, 0, 1, "Discomfort index");
        oled_text(40, 16, 3, "%.0f", di);
        oled_text(0, 50, 1, "%s", feel);
      }
      else
      {
        oled_text(0, 0, 1, "Temperature %.1f", c);
        for (int i = 0; i < HISTORY && i < n; i++)
        {
          float v = history[(n - 1 - i) % HISTORY];
          oled_pixel(127 - i, (int)clampf(63 - v * 1.2f, 10, 63), true); /* 0–44 °C */
        }
      }
      oled_show();
    }
    wait_ms(10);
  }
}
