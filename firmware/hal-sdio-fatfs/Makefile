TARGET := hal-sdio-fatfs
FATFS  := ../vendor/fatfs
SRCS   := main.c $(FATFS)/ff.c
# (The FatFs configuration of the SPI example.)
EXTRA_CFLAGS := -I../hal-spi-sd-logger -I$(FATFS)
include ../hal-common/hal.mk
