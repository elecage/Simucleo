/*
 * kit.h — small drivers for the application examples (firmware/app-*).
 *
 * The hal-* examples set every peripheral up in full, as CubeMX writes it.
 * The app-* ones are about what a device does, so they share these thin
 * layers over the HAL: pins by their Arduino names, and one or two calls
 * per module. The sources are firmware/hal-common/Src/kit_*.c; the code tab
 * links the same files, prebuilt.
 *
 * Shared resources: USART2 console, TIM5 microseconds, TIM11 for
 * timer_every(), I2C1 on D15/D14, SPI1 on D13–D11, USART1 on D8/D2.
 */
#ifndef KIT_H
#define KIT_H

#include <math.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "main.h"

/* ------------------------------------------------------------- pins */

typedef enum
{
  D0, D1, D2, D3, D4, D5, D6, D7, D8, D9, D10, D11, D12, D13, D14, D15,
  A0, A1, A2, A3, A4, A5,
  BUTTON, /* B1 on the board: low while pressed */
  NO_PIN,
  LED = D13 /* LD2 on the board */
} Pin;

/* Clock 84 MHz, console 115200 baud, LD2 output, B1 input. Call it first. */
void kit_init(void);

void pin_out(Pin p);              /* push-pull output, low */
void pin_open_drain(Pin p);       /* open drain with pull-up, released */
void pin_in(Pin p);               /* input, floating */
void pin_in_pullup(Pin p);        /* input with the internal pull-up */
void pin_write(Pin p, int level);
void pin_toggle(Pin p);
int pin_read(Pin p);

/* ------------------------------------------------------------- time */

uint32_t millis(void);
uint32_t micros(void);            /* wraps after 71 minutes */
void wait_ms(uint32_t ms);        /* sleeps between interrupts */
void wait_us(uint32_t us);

/* True once every `ms`: static uint32_t t; if (every(&t, 500)) … */
bool every(uint32_t *last, uint32_t ms);

/* Call `fn` from an interrupt every `us` microseconds (TIM11). */
void timer_every(uint32_t us, void (*fn)(void));

/* Call `fn` on edges of `p` (EXTI). One pin per line number. */
typedef enum { RISING = 1, FALLING = 2, BOTH = 3 } Edge;
void on_edge(Pin p, Edge edge, void (*fn)(void));

/* ---------------------------------------------------------- buttons */

/* A button to GND, debounced: static Button up = {D4}; (pull-up is set).
 * From its first use on SysTick watches it, so a press during a beep or a
 * slow display is not lost. */
typedef struct
{
  Pin pin;
  bool ready;
  volatile bool down, pressed;
  uint8_t changing; /* ms at the other level */
} Button;

bool button_pressed(Button *b);              /* once per press */
bool button_held(Button *b, uint32_t ms);    /* once, after `ms` down */
bool button_down(Button *b);                 /* debounced state */

/* ---------------------------------------------------------- console */

/* A line typed on the console (Enter ends it), without waiting. */
bool console_line(char *buf, int size);

/* ------------------------------------------------------ analog, PWM */

int adc_read(Pin p);              /* A0–A5: 0–4095 */
float adc_volts(Pin p);           /* 0–3.3 V */
int map_range(int x, int in0, int in1, int out0, int out1); /* clamped */

/* PWM pins: D2–D12, LED, D14, D15, A0, A1, A3. Pins of one timer share the
 * frequency: D3 D6 LED A0 A1 (TIM2), D4 D5 D9 D11 D12 A3 (TIM3), D2 D7 D8
 * (TIM1), D10 D14 D15 (TIM4). D4, D9 and D11 are one channel, as are
 * D5/D12, D3/A1 and LED/A0. */
void pwm_init(Pin p, uint32_t hz);
void pwm_write(Pin p, float duty); /* 0–1 */
void servo_init(Pin p);
void servo_write(Pin p, float degrees); /* 0–180 */
void tone(Pin p, uint32_t hz);     /* passive buzzer; 0 = silence */
void beep(Pin p, uint32_t hz, uint32_t ms); /* waits */

/* ---------------------------------------------------- I2C (D15 SCL, D14 SDA) */

void i2c_init(void);               /* 400 kHz */
bool i2c_write(uint8_t addr, const void *data, int n);
bool i2c_read(uint8_t addr, void *data, int n);
bool i2c_reg_write(uint8_t addr, uint8_t reg, uint8_t value);
bool i2c_reg_read(uint8_t addr, uint8_t reg, void *data, int n);

/* SSD1306 128×64 at 0x3C. Draw, then oled_show(). */
bool oled_init(void);
void oled_clear(void);
void oled_pixel(int x, int y, bool on);
void oled_line(int x0, int y0, int x1, int y1);
void oled_rect(int x, int y, int w, int h, bool filled);
void oled_text(int x, int y, int scale, const char *fmt, ...) __attribute__((format(printf, 4, 5)));
void oled_bar(int x, int y, int w, int h, float fraction);
void oled_show(void);

/* HD44780 16×2 behind a PCF8574 at 0x27. */
bool lcd_init(void);
void lcd_print(int row, const char *fmt, ...) __attribute__((format(printf, 2, 3)));

bool aht20_read(float *celsius, float *humidity);

typedef struct { int year, month, day, weekday, hour, minute, second; } Clock;
bool rtc_read(Clock *c);           /* DS3231, 24-hour */
bool rtc_write(const Clock *c);

bool bh1750_read(float *lux);
bool ina219_read(float *volts, float *milliamps);

/* MPU-6050: tilt in degrees from gravity, acceleration in g, turning in °/s. */
typedef struct { float ax, ay, az, gx, gy, gz, roll, pitch; } Motion;
bool mpu_init(void);
bool mpu_read(Motion *m);

/* AT24C32 at 0x57: 4096 bytes that survive a power cut. */
bool eeprom_read(uint16_t at, void *data, int n);
bool eeprom_write(uint16_t at, const void *data, int n);

/* PCA9685 at 0x40, 16 servos. */
bool pca_init(void);
bool pca_servo(int channel, float degrees);

/* ---------------------------------------------------- other modules */

/* HC-SR04: distance in cm, or -1 without an echo. */
void sonar_init(Pin trig, Pin echo);
float sonar_read(void);

/* DHT22 on any pin. Read it at most every 2 s. */
bool dht22_read(Pin p, float *celsius, float *humidity);

/* HX711: the raw 24-bit value; false while none is ready. */
void hx711_init(Pin sck, Pin dt);
bool hx711_read(int32_t *raw);

/* 4×4 keypad: the key that was just pressed ('0'–'9', 'A'–'D', '*', '#') or 0. */
void keypad_init(const Pin rows[4], const Pin cols[4]);
char keypad_key(void);

/* TM1637 four digits; decimal numbers, or HH:MM with the colon. */
void tm1637_init(Pin clk, Pin dio);
void tm1637_number(int value);
void tm1637_time(int left, int right, bool colon);
void tm1637_text(const char *four); /* 0–9, A–F, '-', ' ' and a few letters */

/* IR remote (NEC): the command of a new press, or -1. */
void ir_init(Pin p);
int ir_key(void);

/* NeoPixels on D5 (TIM3 + DMA), up to 64. Colours are 0xRRGGBB. */
void pixels_init(int count);
void pixels_set(int i, uint32_t rgb);
void pixels_fill(uint32_t rgb);
void pixels_show(void);
uint32_t rgb(float r, float g, float b);              /* each 0–1 */
uint32_t hsv(float hue, float saturation, float value); /* hue 0–360 */

/* RC522 on SPI1 (SDA D10, RST D9): the UID of a newly placed card, 0 if none. */
bool rfid_init(void);
uint32_t rfid_card(void);

/* HC-05 on USART1 (TXD → D2, RXD → D8), 9600 baud. */
void bt_init(void);
bool bt_line(char *buf, int size);
void bt_printf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));

/* Quadrature encoder on a timer: D7+D8 (TIM1), D5+D4 (TIM3). Four counts
 * per pulse, signed, 32 bits. */
void encoder_init(Pin a);
int32_t encoder_count(Pin a);

/* Two-input motor driver: speed −1…1. Both pins must be PWM pins. */
typedef struct { Pin a, b; } Motor;
void motor_init(Motor m);
void motor_drive(Motor m, float speed);

/* PID with output limits; the integral stops growing at a limit. */
typedef struct { float kp, ki, kd, min, max, integral, last; bool started; } Pid;
float pid_step(Pid *c, float target, float measured, float dt);

float clampf(float x, float lo, float hi);

/* The robot car: motors D3/D6 (left) and D5/A3 (right), line sensors S1–S5
 * on D7 D8 D9 D10 D11, TRIG D12, ECHO D4, wheel encoders A0 (left) and
 * A1 (right). */
void robot_init(void);
void robot_drive(float left, float right); /* −1…1 */
int robot_line(void);                      /* bits 0–4 = S1–S5, 1 = black */
/* Where the line is: −2 (left) … 2 (right); false when no sensor sees it. */
bool robot_line_position(float *pos);
float robot_distance(void);                /* cm */
void robot_ticks(int32_t *left, int32_t *right); /* 40 per turn, both edges */

#endif
