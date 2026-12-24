/*
 * Study timer (Pomodoro): focus and rest in turn, shown as a shrinking ring.
 *
 *   D15/D14  SSD1306 OLED      D8  passive buzzer
 *   D4  button to GND: start / pause     D5  button to GND: skip
 *
 * 25 and 5 minutes are shortened to 25 and 5 seconds to watch it work.
 */
#include "kit.h"

#define FOCUS_S 25 /* × 60 in real life */
#define REST_S 5

int main(void)
{
  static Button start = {D4}, skip = {D5};
  bool running = false, focus = true;
  int left_ms = FOCUS_S * 1000, rounds = 0;
  uint32_t last = 0, t = 0;
  kit_init();
  oled_init();
  printf("Study timer: D4 starts\r\n");
  while (1)
  {
    uint32_t now = millis();
    if (running)
    {
      left_ms -= (int)(now - last);
    }
    last = now;
    if (button_pressed(&start))
    {
      running = !running;
      printf("%s\r\n", running ? "go" : "paused");
    }
    if (button_pressed(&skip) || left_ms <= 0)
    {
      if (focus && left_ms <= 0)
      {
        rounds++;
      }
      focus = !focus;
      left_ms = (focus ? FOCUS_S : REST_S) * 1000;
      printf("%s (rounds: %d)\r\n", focus ? "focus" : "rest", rounds);
      beep(D8, focus ? 1000 : 1500, 100);
      wait_ms(60);
      beep(D8, focus ? 1500 : 1000, 100);
      last = millis();
    }
    if (every(&t, 100))
    {
      int s = (left_ms + 999) / 1000;
      float part = (float)left_ms / (float)((focus ? FOCUS_S : REST_S) * 1000);
      oled_clear();
      for (int i = 0; i < 90 && (float)i < part * 90; i++) /* clockwise from the top */
      {
        float a = (float)i * 0.0698f;
        int x = 32 + (int)(28 * sinf(a)), y = 32 - (int)(28 * cosf(a));
        oled_rect(x - 1, y - 1, 3, 3, true);
      }
      oled_text(15, 25, 2, "%3d", s);
      oled_text(70, 8, 1, focus ? "FOCUS" : "REST");
      oled_text(70, 28, 1, running ? "running" : "paused");
      oled_text(70, 48, 1, "round %d", rounds);
      oled_show();
    }
    wait_ms(5);
  }
}
