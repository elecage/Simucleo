/*
 * Model lift with four floors on a stepper motor.
 *
 *   D8–D11  ULN2003 IN1–IN4 (28BYJ-48 stepper)
 *   D3 D4 D5 D6  call buttons of floors 1–4 (to GND)
 *   D15/D14  16×2 LCD 0x27
 *
 * It goes on in one direction while someone wants to go that way, then
 * turns round — the way real lifts serve their calls.
 */
#include "kit.h"

#define STEPS_PER_FLOOR 512 /* 1/8 turn of the drum: 4096 half steps a turn */

static const Pin COILS[4] = {D8, D9, D10, D11};
static volatile int position, goal; /* half steps */

/* Runs from the timer: one half step towards the goal. */
static void step(void)
{
  static const uint8_t HALF[8] = {0x1, 0x3, 0x2, 0x6, 0x4, 0xC, 0x8, 0x9};
  if (position == goal)
  {
    return;
  }
  position += goal > position ? 1 : -1;
  uint8_t c = HALF[position & 7];
  for (int i = 0; i < 4; i++)
  {
    pin_write(COILS[i], c >> i & 1);
  }
}

int main(void)
{
  static Button call[4] = {{D3}, {D4}, {D5}, {D6}};
  bool wanted[4] = {false};
  int floor = 0, dir = 1;
  bool moving = false;
  uint32_t door = 0;
  kit_init();
  for (int i = 0; i < 4; i++)
  {
    pin_out(COILS[i]);
  }
  lcd_init();
  lcd_print(0, "Floor 1");
  timer_every(1200, step);
  printf("Lift at floor 1\r\n");
  while (1)
  {
    for (int i = 0; i < 4; i++)
    {
      if (button_pressed(&call[i]))
      {
        wanted[i] = true;
        printf("call: floor %d\r\n", i + 1);
      }
    }
    if (moving && position == goal)
    {
      moving = false;
      floor += dir;
      lcd_print(0, "Floor %d", floor + 1);
      printf("floor %d\r\n", floor + 1);
    }
    if (!moving && wanted[floor])
    {
      wanted[floor] = false;
      door = millis();
      printf("doors open at floor %d\r\n", floor + 1);
      lcd_print(1, "Doors open");
    }
    if (!moving && (door == 0 || millis() - door > 1500))
    {
      bool ahead = false, behind = false;
      for (int i = 0; i < 4; i++)
      {
        ahead = ahead || (wanted[i] && (i - floor) * dir > 0);
        behind = behind || (wanted[i] && (i - floor) * dir < 0);
      }
      if (!ahead && behind)
      {
        dir = -dir;
      }
      if (ahead || behind)
      {
        goal = (floor + dir) * STEPS_PER_FLOOR;
        moving = true;
        lcd_print(1, dir > 0 ? "Going up" : "Going down");
      }
      else if (door != 0)
      {
        lcd_print(1, " ");
        door = 0;
      }
    }
    wait_ms(5);
  }
}
