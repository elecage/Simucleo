/*
 * Reaction game for two: who presses first after the light goes on?
 *
 *   D6  LED (go!), D8 passive buzzer
 *   D4  button of player A, D5 button of player B (to GND)
 *   D15/D14  16×2 LCD 0x27
 *
 * Edges are timed by interrupts to the microsecond. Pressing too early
 * loses the round.
 */
#include "kit.h"

static volatile uint32_t pressed_at[2];
static volatile bool pressed[2];

static void press(int i)
{
  if (!pressed[i])
  {
    pressed_at[i] = micros();
    pressed[i] = true;
  }
}
static void press_a(void) { press(0); }
static void press_b(void) { press(1); }

int main(void)
{
  int score[2] = {0, 0};
  kit_init();
  pin_out(D6);
  on_edge(D4, FALLING, press_a);
  on_edge(D5, FALLING, press_b);
  lcd_init();
  printf("Reaction game: A = D4, B = D5\r\n");
  while (1)
  {
    lcd_print(0, "A %d : %d B", score[0], score[1]);
    lcd_print(1, "Get ready...");
    wait_ms(1500);
    pressed[0] = pressed[1] = false;
    uint32_t t0 = millis();
    srand(micros());
    uint32_t delay = 1500 + (uint32_t)rand() % 3000;
    while (millis() - t0 < delay && !pressed[0] && !pressed[1])
    {
      __WFI();
    }
    int winner = -1;
    if (pressed[0] || pressed[1])
    {
      winner = pressed[0] ? 1 : 0; /* the other one */
      printf("%c was too early\r\n", winner ? 'A' : 'B');
      lcd_print(1, "%c too early!", winner ? 'A' : 'B');
      beep(D8, 200, 400);
    }
    else
    {
      uint32_t go = micros();
      pin_write(D6, 1);
      while (!pressed[0] && !pressed[1] && micros() - go < 3000000)
      {
        __WFI();
      }
      wait_ms(2); /* the other edge may be only microseconds behind */
      if (pressed[0] || pressed[1])
      {
        winner = !pressed[1] || (pressed[0] && pressed_at[0] - go < pressed_at[1] - go) ? 0 : 1;
        float ms = (float)(pressed_at[winner] - go) / 1000;
        printf("%c wins: %.1f ms\r\n", 'A' + winner, ms);
        lcd_print(1, "%c wins %.0f ms", 'A' + winner, ms);
        beep(D8, 1500, 150);
      }
      else
      {
        printf("nobody pressed\r\n");
        lcd_print(1, "Nobody?");
      }
      pin_write(D6, 0);
    }
    if (winner >= 0)
    {
      score[winner]++;
    }
    wait_ms(1500);
  }
}
