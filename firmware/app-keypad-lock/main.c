/*
 * Keypad door lock: type a 4-digit code to open the door for 5 seconds.
 *
 *   Keypad rows D2 D3 D4 D5, columns D6 D7 D8 D9
 *   D10  relay module IN (low = on) → solenoid lock on 5 V
 *   D15/D14  I2C: 16×2 LCD 0x27, AT24C32 EEPROM 0x57 (keeps the code)
 *   D12  passive buzzer
 *
 *   1234#        opens (the first code)
 *   *1234*5678#  changes the code to 5678
 * Three wrong codes lock the keypad for 10 seconds.
 */
#include "kit.h"

#define OPEN_MS 5000
#define BLOCK_MS 10000
#define MAGIC 0xA5

typedef struct { uint8_t magic; char code[5]; } Saved;

static Saved saved = {MAGIC, "1234"};
static char typed[16];
static int length, failures;
static uint32_t opened_at, blocked_at;
static bool open_now, blocked;

static void lock(bool open)
{
  open_now = open;
  opened_at = millis();
  pin_write(D10, !open); /* the relay module switches on a low level */
  lcd_print(0, open ? "Welcome!" : "Enter the code");
  lcd_print(1, " ");
  printf("%s\r\n", open ? "door open" : "door locked");
}

static void enter(void)
{
  char old[5] = "", new[5] = "";
  if (typed[0] == '*' && length == 10 && typed[5] == '*')
  {
    memcpy(old, typed + 1, 4);
    memcpy(new, typed + 6, 4);
  }
  bool change = old[0] != 0;
  if (strcmp(change ? old : typed, saved.code) == 0)
  {
    failures = 0;
    beep(D12, 1500, 80);
    if (change)
    {
      strcpy(saved.code, new);
      eeprom_write(0, &saved, sizeof saved);
      printf("code changed\r\n");
      lcd_print(1, "Code changed");
    }
    else
    {
      lock(true);
    }
  }
  else
  {
    failures++;
    printf("wrong code (%d)\r\n", failures);
    lcd_print(1, "Wrong code");
    beep(D12, 300, 400);
    if (failures >= 3)
    {
      blocked = true;
      blocked_at = millis();
      printf("keypad blocked\r\n");
      lcd_print(0, "Blocked. Wait");
    }
  }
}

int main(void)
{
  static const Pin rows[4] = {D2, D3, D4, D5}, cols[4] = {D6, D7, D8, D9};
  kit_init();
  keypad_init(rows, cols);
  pin_out(D10);
  lcd_init();
  Saved s;
  if (eeprom_read(0, &s, sizeof s) && s.magic == MAGIC)
  {
    saved = s;
  }
  lock(false);
  while (1)
  {
    char k = keypad_key();
    if (blocked)
    {
      if (millis() - blocked_at > BLOCK_MS)
      {
        blocked = false;
        failures = 0;
        lock(false);
      }
    }
    else if (k == '#')
    {
      typed[length] = 0;
      enter();
      length = 0;
    }
    else if (k != 0 && length < 15)
    {
      typed[length++] = k;
      beep(D12, 2000, 20);
      lcd_print(1, "%.*s", length, "***************");
    }
    if (open_now && millis() - opened_at > OPEN_MS)
    {
      lock(false);
    }
    wait_ms(5);
  }
}
