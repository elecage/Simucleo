/*
 * Parks 15 cm before a wall, softly: speed in proportion to the distance.
 *
 *   Robot car: motors D3 D6 / D5 A3, ultrasonic TRIG D12, ECHO D4
 *   D15/D14  SSD1306 OLED: distance and speed
 *   D2  passive buzzer: beeps faster the nearer it gets
 *
 * Move the box afterwards: the car follows it and keeps its distance, like
 * adaptive cruise control.
 */
#include "kit.h"

#define WANTED 15.0f

int main(void)
{
  float d = 100, v = 0;
  uint32_t t = 0, show = 0, still = 0;
  bool parked = false;
  kit_init();
  robot_init();
  oled_init();
  printf("Parking: %.0f cm\r\n", WANTED);
  while (1)
  {
    if (every(&t, 40))
    {
      d = robot_distance();
      v = clampf((d - WANTED) * 0.03f, -0.4f, 0.6f);
      if (fabsf(d - WANTED) < 1)
      {
        v = 0;
      }
      else if (fabsf(v) < 0.2f)
      {
        v = v < 0 ? -0.2f : 0.2f; /* less would not move the motors */
      }
      robot_drive(v, v);
      if (v != 0)
      {
        still = millis();
      }
      if (parked != (millis() - still > 500))
      {
        parked = !parked;
        printf(parked ? "parked at %.1f cm\r\n" : "moving, %.1f cm\r\n", d);
      }
    }
    uint32_t period = (uint32_t)clampf(d * 8, 100, 1500);
    pin_write(LED, millis() % period < 60);
    tone(D2, !parked && d < 100 && millis() % period < 40 ? 1500 : 0);
    if (every(&show, 200))
    {
      oled_clear();
      oled_text(0, 0, 2, "%.0f cm", d);
      oled_bar(0, 24, 128, 12, d / 100);
      oled_text(0, 46, 1, parked ? "PARKED" : "speed %.0f %%", v * 100);
      oled_show();
    }
    wait_ms(2);
  }
}
