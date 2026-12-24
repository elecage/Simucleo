/*
 * Garage door opener that will not close on anything.
 *
 *   D4   button to GND: open / stop / close
 *   D9   servo that moves the door (0° closed, 90° open)
 *   D2   IR obstacle sensor in the doorway (low = something there)
 *   D5   green LED (open), D6 red LED (blinks while moving), D8 buzzer
 *
 * If something is in the way while it closes, the door opens again.
 */
#include "kit.h"

typedef enum { CLOSED, OPENING, OPEN, CLOSING, STOPPED } State;
static const char *const NAMES[] = {"closed", "opening", "open", "closing", "stopped"};

int main(void)
{
  static Button btn = {D4};
  State state = CLOSED, before = OPENING;
  float angle = 0;
  kit_init();
  servo_init(D9);
  pin_in(D2);
  pin_out(D5);
  pin_out(D6);
  printf("door closed\r\n");
  while (1)
  {
    State next = state;
    bool blocked = !pin_read(D2);
    bool moving = state == OPENING || state == CLOSING;
    if (state == OPENING)
    {
      angle += 0.5f;
      next = angle >= 90 ? OPEN : OPENING;
    }
    else if (state == CLOSING)
    {
      angle -= 0.5f;
      next = angle <= 0 ? CLOSED : CLOSING;
      if (blocked)
      {
        printf("obstacle! ");
        next = OPENING;
      }
    }
    if (button_pressed(&btn))
    {
      if (moving)
      {
        before = state;
        next = STOPPED;
      }
      else
      {
        next = state == CLOSED || (state == STOPPED && before == CLOSING) ? OPENING : CLOSING;
        if (next == CLOSING && blocked)
        {
          printf("something is in the doorway\r\n");
          next = state;
        }
      }
    }
    if (next != state)
    {
      state = next;
      printf("door %s\r\n", NAMES[state]);
    }
    servo_write(D9, angle);
    pin_write(D5, state == OPEN);
    pin_write(D6, moving && millis() / 250 % 2);
    tone(D8, state == CLOSING && millis() % 500 < 100 ? 1000 : 0);
    wait_ms(20);
  }
}
