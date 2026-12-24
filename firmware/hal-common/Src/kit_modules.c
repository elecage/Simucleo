/* kit: modules on plain pins — ultrasonic, DHT22, HX711, keypad, TM1637
 * and the IR receiver. See kit.h. */
#include "kit.h"

/* ---------------------------------------------------------- HC-SR04 */

static Pin sonar_trig, sonar_echo;
static volatile uint32_t echo_up, echo_us;
static volatile bool echo_seen;

static void echo_edge(void)
{
  if (pin_read(sonar_echo))
  {
    echo_up = micros();
  }
  else
  {
    echo_us = micros() - echo_up;
    echo_seen = true;
  }
}

void sonar_init(Pin trig, Pin echo)
{
  sonar_trig = trig;
  sonar_echo = echo;
  pin_out(trig);
  pin_in(echo);
  on_edge(echo, BOTH, echo_edge);
}

float sonar_read(void)
{
  uint32_t t0 = millis();
  echo_seen = false;
  pin_write(sonar_trig, 1);
  wait_us(10);
  pin_write(sonar_trig, 0);
  while (!echo_seen)
  {
    if (millis() - t0 > 30)
    {
      return -1; /* not connected, or nothing within 4 m */
    }
    __WFI(); /* the echo's interrupt wakes it */
  }
  return echo_us > 25000 ? -1 : (float)echo_us / 58.3f;
}

/* ------------------------------------------------------------ DHT22 */

/* How long the line stays at `level`, or 0 after 200 µs. */
static uint32_t level_us(Pin p, int level)
{
  uint32_t t0 = micros();
  while (pin_read(p) == level)
  {
    if (micros() - t0 > 200)
    {
      return 0;
    }
  }
  return micros() - t0 + 1;
}

bool dht22_read(Pin p, float *celsius, float *humidity)
{
  uint8_t b[5] = {0};
  pin_open_drain(p);
  pin_write(p, 0);
  wait_ms(2);
  pin_write(p, 1);
  wait_us(5);
  if (!level_us(p, 1) || !level_us(p, 0) || !level_us(p, 1)) /* the sensor's 80 µs low, 80 µs high */
  {
    return false;
  }
  for (int i = 0; i < 40; i++)
  {
    uint32_t low = level_us(p, 0), high = level_us(p, 1);
    if (!low || !high)
    {
      return false;
    }
    b[i / 8] = (uint8_t)(b[i / 8] << 1 | (high > 48)); /* 27 µs = 0, 70 µs = 1 */
  }
  if ((uint8_t)(b[0] + b[1] + b[2] + b[3]) != b[4])
  {
    return false;
  }
  *humidity = (float)(b[0] << 8 | b[1]) / 10;
  *celsius = (float)((b[2] & 0x7F) << 8 | b[3]) / 10 * (b[2] & 0x80 ? -1 : 1);
  return true;
}

/* ------------------------------------------------------------ HX711 */

static Pin hx_sck, hx_dt;

void hx711_init(Pin sck, Pin dt)
{
  hx_sck = sck;
  hx_dt = dt;
  pin_out(sck);
  pin_in(dt);
}

bool hx711_read(int32_t *raw)
{
  if (pin_read(hx_dt))
  {
    return false; /* still converting */
  }
  uint32_t v = 0;
  for (int i = 0; i < 25; i++) /* the 25th pulse: channel A, gain 128 next */
  {
    pin_write(hx_sck, 1);
    wait_us(1);
    if (i < 24)
    {
      v = v << 1 | (uint32_t)pin_read(hx_dt);
    }
    pin_write(hx_sck, 0);
    wait_us(1);
  }
  *raw = (int32_t)(v << 8) >> 8; /* sign-extend 24 bits */
  return true;
}

/* ----------------------------------------------------------- keypad */

static Pin key_rows[4], key_cols[4];

void keypad_init(const Pin rows[4], const Pin cols[4])
{
  for (int i = 0; i < 4; i++)
  {
    key_rows[i] = rows[i];
    key_cols[i] = cols[i];
    pin_open_drain(rows[i]);
    pin_in_pullup(cols[i]);
  }
}

char keypad_key(void)
{
  static const char KEYS[4][5] = {"123A", "456B", "789C", "*0#D"};
  static char last, reported;
  static uint32_t since;
  char now = 0;
  for (int r = 0; r < 4; r++)
  {
    pin_write(key_rows[r], 0);
    wait_us(5);
    for (int c = 0; c < 4; c++)
    {
      if (!pin_read(key_cols[c]))
      {
        now = KEYS[r][c];
      }
    }
    pin_write(key_rows[r], 1);
  }
  if (now != last)
  {
    last = now;
    since = millis();
  }
  if (millis() - since < 20 || now == reported)
  {
    return 0;
  }
  reported = now;
  return now;
}

/* ----------------------------------------------------------- TM1637 */

static Pin tm_clk, tm_dio;

void tm1637_init(Pin clk, Pin dio)
{
  tm_clk = clk;
  tm_dio = dio;
  pin_open_drain(clk);
  pin_open_drain(dio);
}

static void tm_line(Pin p, int level)
{
  pin_write(p, level);
  wait_us(3);
}

static void tm_send(const uint8_t *bytes, int n)
{
  tm_line(tm_dio, 0); /* start: DIO falls while CLK is high */
  for (int i = 0; i < n; i++)
  {
    for (int bit = 0; bit < 8; bit++)
    {
      tm_line(tm_clk, 0);
      tm_line(tm_dio, bytes[i] >> bit & 1);
      tm_line(tm_clk, 1);
    }
    tm_line(tm_clk, 0);
    tm_line(tm_dio, 1); /* the chip pulls it low: acknowledged */
    tm_line(tm_clk, 1);
    tm_line(tm_clk, 0);
  }
  tm_line(tm_dio, 0); /* stop: DIO rises while CLK is high */
  tm_line(tm_clk, 1);
  tm_line(tm_dio, 1);
}

static void tm_segments(const uint8_t seg[4])
{
  uint8_t mode = 0x40, on = 0x8C, data[5] = {0xC0, seg[0], seg[1], seg[2], seg[3]};
  tm_send(&mode, 1);
  tm_send(data, 5);
  tm_send(&on, 1);
}

static uint8_t glyph(char c)
{
  static const char NAMES[] = "0123456789AbCdEFHLPUnorSt-_ ";
  static const uint8_t SEG[] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F, 0x77, 0x7C, 0x39, 0x5E,
                                0x79, 0x71, 0x76, 0x38, 0x73, 0x3E, 0x54, 0x5C, 0x50, 0x6D, 0x78, 0x40, 0x08, 0x00};
  const char *p = c ? strchr(NAMES, c) : NULL;
  return p ? SEG[p - NAMES] : 0;
}

void tm1637_text(const char *four)
{
  uint8_t seg[4] = {0};
  for (int i = 0; i < 4 && four[i]; i++)
  {
    seg[i] = glyph(four[i]);
  }
  tm_segments(seg);
}

void tm1637_number(int value)
{
  char s[12];
  snprintf(s, sizeof s, "%4d", value);
  tm1637_text(strlen(s) > 4 ? "----" : s);
}

void tm1637_time(int left, int right, bool colon)
{
  uint8_t seg[4] = {glyph((char)('0' + left / 10 % 10)), glyph((char)('0' + left % 10)),
                    glyph((char)('0' + right / 10 % 10)), glyph((char)('0' + right % 10))};
  seg[1] |= colon ? 0x80 : 0;
  tm_segments(seg);
}
