/*
 * Burglar alarm for a door: a state machine with an exit delay.
 *
 *   D2  door sensor (reed switch) to GND: high = door open
 *   D3  touch button: arms and disarms
 *   D6  red LED, D8 passive buzzer
 *
 *   OFF → (touch) → LEAVING 5 s → ON → (door opens) → ENTRY 5 s → ALARM
 * Touching the button in any state goes back to OFF.
 */
#include "kit.h"

typedef enum { OFF, LEAVING, ON, ENTRY, ALARM } State;
static const char *const NAMES[] = {"off", "leaving", "armed", "entry", "ALARM"};

static State state;
static uint32_t since;

static void go(State s)
{
  state = s;
  since = millis();
  printf("%s\r\n", NAMES[s]);
}

int main(void)
{
  kit_init();
  pin_in_pullup(D2);
  pin_in(D3);
  pin_out(D6);
  int touched = 0;
  go(OFF);
  while (1)
  {
    uint32_t t = millis() - since;
    bool door_open = pin_read(D2);
    int touch = pin_read(D3);
    if (touch && !touched)
    {
      go(state == OFF ? LEAVING : OFF);
    }
    touched = touch;
    switch (state)
    {
      case OFF:
        pin_write(D6, 0);
        tone(D8, 0);
        break;
      case LEAVING: /* a tick every second while you walk out */
        pin_write(D6, t / 250 % 2);
        tone(D8, t % 1000 < 40 ? 1000 : 0);
        if (t > 5000)
        {
          tone(D8, 0);
          go(ON);
        }
        break;
      case ON:
        pin_write(D6, t % 2000 < 50);
        if (door_open)
        {
          go(ENTRY);
        }
        break;
      case ENTRY: /* time to disarm */
        pin_write(D6, t / 125 % 2);
        tone(D8, t % 500 < 40 ? 1500 : 0);
        if (t > 5000)
        {
          go(ALARM);
        }
        break;
      case ALARM: /* a siren sliding between two pitches */
        pin_write(D6, 1);
        tone(D8, 800 + t / 20 % 40 * 20);
        break;
    }
    wait_ms(10);
  }
}
