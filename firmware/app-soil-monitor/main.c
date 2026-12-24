/*
 * Soil monitor: tells how thirsty a plant is with a face on the OLED.
 *
 *   A0  capacitive soil sensor AO (2.8 V dry … 1.2 V wet)
 *   D15/D14  SSD1306 OLED
 *   D4  button to GND: next plant (cactus, herbs, fern)
 */
#include "kit.h"

int main(void)
{
  static Button next = {D4};
  static const struct { const char *name; int dry, wet; } PLANTS[] = {{"Cactus", 10, 40}, {"Herbs", 35, 75}, {"Fern", 55, 90}};
  int p = 1, before = -1;
  float m = 50;
  uint32_t t = 0;
  kit_init();
  oled_init();
  printf("Soil monitor\r\n");
  while (1)
  {
    if (button_pressed(&next))
    {
      p = (p + 1) % 3;
      before = -1;
    }
    if (every(&t, 200))
    {
      m += (clampf((2.8f - adc_volts(A0)) / 1.6f * 100, 0, 100) - m) * 0.4f;
      int mood = m < (float)PLANTS[p].dry ? 0 : m > (float)PLANTS[p].wet ? 2 : 1;
      static const char *const TEXT[] = {"Water me!", "Happy", "Too wet"};
      if (mood != before)
      {
        printf("%s at %.0f %%: %s\r\n", PLANTS[p].name, m, TEXT[mood]);
        before = mood;
      }
      oled_clear();
      oled_rect(4, 8, 48, 48, false); /* the face */
      oled_rect(16, 22, 5, mood == 0 ? 3 : 7, true);
      oled_rect(36, 22, 5, mood == 0 ? 3 : 7, true);
      for (int x = -10; x <= 10; x++) /* a parabola: smile, line or frown */
      {
        int bend = x * x / 14;
        oled_rect(28 + x, mood == 1 ? 46 - bend : mood == 0 ? 39 + bend : 42, 1, 2, true);
      }
      oled_text(60, 8, 1, "%s", PLANTS[p].name);
      oled_text(60, 22, 2, "%.0f%%", m);
      oled_text(60, 48, 1, "%s", TEXT[mood]);
      oled_show();
    }
    wait_ms(10);
  }
}
