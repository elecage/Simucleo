/*
 * Robot that drives around a room without bumping into anything.
 *
 *   Robot car: motors D3 D6 / D5 A3, ultrasonic TRIG D12, ECHO D4
 *
 * DRIVE until something is near → BACK a little → TURN until the way is
 * free. It turns the other way every time, so corners do not trap it.
 * Drag the box in the room into its way.
 */
#include "kit.h"

typedef enum { DRIVE, BACK, TURN } State;

int main(void)
{
  State state = DRIVE;
  int side = 1, turns = 0;
  uint32_t since = 0, t = 0, check = 0, turn_ms = 0;
  float before = 0;
  kit_init();
  robot_init();
  printf("Room explorer\r\n");
  while (1)
  {
    float d = robot_distance();
    uint32_t in_state = millis() - since;
    State next = state;
    switch (state)
    {
      case DRIVE:
        /* Slower when something comes near. */
        robot_drive(clampf(d / 80, 0.3f, 0.7f), clampf(d / 80, 0.3f, 0.7f));
        /* Driving, yet nothing gets nearer: a corner has caught on something. */
        bool stuck = false;
        if (every(&check, 1000))
        {
          stuck = in_state > 1000 && fabsf(d - before) < 2;
          before = d;
        }
        if (d < 22 || stuck)
        {
          next = BACK;
        }
        break;
      case BACK:
        robot_drive(-0.35f, -0.35f);
        if (in_state > 400)
        {
          next = TURN;
          /* Turn the same way for a while, or it swings to and fro in a corner. */
          side = turns++ % 4 < 3 ? 1 : -1;
          turn_ms = 300 + (uint32_t)rand() % 900; /* not the same way every time */
        }
        break;
      case TURN:
        robot_drive(0.35f * (float)side, -0.35f * (float)side);
        if ((d > 45 && in_state > turn_ms) || in_state > 3000)
        {
          next = DRIVE;
        }
        break;
    }
    if (next != state)
    {
      static const char *const NAMES[] = {"drive", "back", "turn"};
      state = next;
      since = millis();
      printf("%s (%.0f cm)\r\n", NAMES[state], d);
    }
    if (every(&t, 2000))
    {
      printf("%.0f cm ahead, %d turns\r\n", d, turns);
    }
    wait_ms(30);
  }
}
