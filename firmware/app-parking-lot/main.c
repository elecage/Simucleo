/*
 * Car park: a gate that counts the free places.
 *
 *   D2   IR sensor before the gate (low = a car wants in)
 *   D3   IR sensor inside (low = a car wants out)
 *   D9   servo: the barrier
 *   D7/D10  TM1637 CLK/DIO: free places
 *   D5   green LED (free), D6 red LED (full)
 *
 * The barrier stays up until the car has passed both sensors.
 */
#include "kit.h"

#define PLACES 5

typedef enum { IDLE, LETTING_IN, LETTING_OUT } State;

int main(void)
{
  State state = IDLE;
  int free_places = PLACES;
  bool reached = false;
  uint32_t since = 0;
  kit_init();
  pin_in(D2);
  pin_in(D3);
  pin_out(D5);
  pin_out(D6);
  servo_init(D9);
  tm1637_init(D7, D10);
  tm1637_number(free_places);
  printf("Car park: %d places\r\n", PLACES);
  while (1)
  {
    bool outside = !pin_read(D2), inside = !pin_read(D3);
    if (state == IDLE)
    {
      if (inside && free_places < PLACES)
      {
        state = LETTING_OUT;
      }
      else if (outside && free_places > 0)
      {
        state = LETTING_IN;
      }
      reached = false;
      since = millis();
    }
    else
    {
      bool far_side = state == LETTING_IN ? inside : outside;
      if (far_side)
      {
        reached = true;
      }
      if (reached && !inside && !outside)
      {
        free_places += state == LETTING_IN ? -1 : 1;
        printf("car %s: %d free\r\n", state == LETTING_IN ? "in" : "out", free_places);
        tm1637_number(free_places);
        state = IDLE;
      }
      else if (!reached && !inside && !outside && millis() - since > 5000)
      {
        printf("the car turned back\r\n");
        state = IDLE;
      }
    }
    servo_write(D9, state == IDLE ? 0 : 90);
    pin_write(D5, free_places > 0);
    pin_write(D6, free_places == 0);
    wait_ms(20);
  }
}
