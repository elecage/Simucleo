/*
 * Pet feeder: pours food until the bowl weighs enough.
 *
 *   D2/D3    HX711 SCK/DT: the bowl on a load cell
 *   D9       servo: the flap of the food container
 *   D15/D14  16×2 LCD 0x27
 *   D4       button to GND: feed now
 *
 * It also feeds by itself every 60 s (a real one: every 8 hours). Drag the
 * weight on the sensor to pour. If the bowl does not get heavier for 10 s,
 * the container is empty or jammed and the flap closes.
 */
#include "kit.h"

#define PORTION_G 200
#define ZERO 84210.0f
#define COUNTS_PER_G 420.0f

int main(void)
{
  static Button now = {D4};
  float grams = 0, start = 0, best = 0;
  bool pouring = false;
  uint32_t last_meal = 0, progress = 0, t = 0;
  int32_t raw;
  kit_init();
  hx711_init(D2, D3);
  servo_init(D9);
  lcd_init();
  printf("Pet feeder: %d g a meal\r\n", PORTION_G);
  while (1)
  {
    if (hx711_read(&raw))
    {
      grams = ((float)raw - ZERO) / COUNTS_PER_G;
    }
    bool due = millis() - last_meal > 60000;
    if (!pouring && (button_pressed(&now) || due))
    {
      last_meal = millis();
      if (grams > PORTION_G / 2)
      {
        printf("there is still food (%.0f g)\r\n", grams);
      }
      else
      {
        pouring = true;
        start = best = grams;
        progress = millis();
        printf("pouring\r\n");
      }
    }
    if (pouring)
    {
      if (grams > best + 2)
      {
        best = grams;
        progress = millis();
      }
      if (grams - start >= PORTION_G)
      {
        pouring = false;
        printf("done: %.0f g\r\n", grams - start);
      }
      else if (millis() - progress > 10000)
      {
        pouring = false;
        printf("no food coming: check the container\r\n");
      }
    }
    servo_write(D9, pouring ? 90 : 0);
    if (every(&t, 250))
    {
      lcd_print(0, "Bowl %5d g", (int)grams); /* the cell's noise gives no "-0" */
      lcd_print(1, pouring ? "Pouring..." : "Next in %lu s", (unsigned long)(60 - (millis() - last_meal) / 1000));
    }
    wait_ms(10);
  }
}
