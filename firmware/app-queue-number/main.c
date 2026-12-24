/*
 * Waiting numbers, as in a bank: customers take one, the desk calls the next.
 *
 *   D4  button to GND: take a number
 *   D5  button to GND: call the next one
 *   D9/D10   TM1637 CLK/DIO: number being served
 *   D15/D14  16×2 LCD 0x27: how many wait
 *   D8  passive buzzer (ding dong)
 */
#include "kit.h"

int main(void)
{
  static Button take = {D4}, call = {D5};
  static uint32_t taken_at[100];
  int given = 0, called = 0;
  float average = 0;
  kit_init();
  tm1637_init(D9, D10);
  lcd_init();
  tm1637_number(0);
  lcd_print(0, "Take a number");
  printf("Queue ready\r\n");
  while (1)
  {
    bool changed = false;
    if (button_pressed(&take) && given - called < 99)
    {
      given++;
      taken_at[given % 100] = millis();
      printf("ticket %d, %d ahead\r\n", given, given - called - 1);
      beep(D8, 1500, 40);
      changed = true;
    }
    if (button_pressed(&call))
    {
      if (called == given)
      {
        printf("nobody is waiting\r\n");
      }
      else
      {
        called++;
        float waited = (float)(millis() - taken_at[called % 100]) / 1000;
        average = called == 1 ? waited : average * 0.7f + waited * 0.3f;
        printf("number %d, please (waited %.1f s)\r\n", called, waited);
        tm1637_number(called);
        beep(D8, 784, 200);
        beep(D8, 622, 300);
        changed = true;
      }
    }
    if (changed)
    {
      lcd_print(0, "Waiting: %d", given - called);
      lcd_print(1, "Average %.0f s", average);
    }
    wait_ms(5);
  }
}
