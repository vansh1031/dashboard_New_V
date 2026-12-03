/*
  Predictive maintenance sensor node — Arduino Uno
  ------------------------------------------------
  Streams one JSON line per sample over USB serial (115200 baud) to the Jetson AGX Orin:
    {"temperature":41.2,"vibration":0.284,"current":2.71,"voltage":12.08,"rpm":1492}

  Wiring (change pins / calibration below to match your hardware):
    A0  LM35 temperature sensor        (Vout, 10 mV/°C)              -> temperature  [°C]
    A1  ADXL335 accelerometer, Z axis  (powered from 3.3 V)          -> vibration    [g RMS]
    A2  ACS712-05B current sensor      (185 mV/A, 2.5 V at 0 A)      -> current      [A RMS]
    A3  Voltage sensor module / divider (e.g. 30k:7.5k, ratio 5.0)   -> voltage      [V]
    D2  IR / Hall speed sensor (digital pulse, interrupt 0)          -> rpm          [RPM]

  The key names must match "key" in config.json on the Jetson. To add a sensor, add a
  reading here, print it as "name":value, and add an entry with the same key in config.json.
*/

// ---------------- pins ----------------
const uint8_t PIN_TEMP    = A0;
const uint8_t PIN_VIB     = A1;
const uint8_t PIN_CURRENT = A2;
const uint8_t PIN_VOLTAGE = A3;
const uint8_t PIN_RPM     = 2;      // must be an interrupt pin (2 or 3 on the Uno)

// ---------------- calibration ----------------
const float VREF              = 5.0;     // ADC reference (measure your 5 V rail for accuracy)
const float LM35_V_PER_C      = 0.010;
const float ADXL_ZERO_G_V     = 1.65;    // only used for reference; RMS removes the DC part
const float ADXL_V_PER_G      = 0.330;   // 330 mV/g at 3.3 V supply
const float ACS712_ZERO_V     = 2.50;    // auto-calibrated at start-up (motor must be OFF)
const float ACS712_V_PER_A    = 0.185;   // 5 A: 0.185, 20 A: 0.100, 30 A: 0.066
const float VOLTAGE_RATIO     = 5.0;     // divider ratio of the voltage module
const uint8_t PULSES_PER_REV  = 1;       // marks / magnets on the shaft

const unsigned long SAMPLE_MS = 500;     // one JSON line every 500 ms (2 Hz)
const int WINDOW              = 200;     // fast ADC samples per RMS window

volatile unsigned long pulseCount = 0;
float currentZero = ACS712_ZERO_V;
unsigned long lastSend = 0, lastRpmTime = 0;

void onPulse() { pulseCount++; }

float adcToVolts(int raw) { return raw * VREF / 1023.0; }

float readAverageVolts(uint8_t pin, int n) {
  long sum = 0;
  for (int i = 0; i < n; i++) sum += analogRead(pin);
  return adcToVolts(sum / n);
}

// RMS of the AC component (removes DC offset) — used for vibration and current
float readAcRms(uint8_t pin, float &meanOut) {
  static int buf[WINDOW];
  long sum = 0;
  for (int i = 0; i < WINDOW; i++) { buf[i] = analogRead(pin); sum += buf[i]; }
  float mean = (float)sum / WINDOW;
  float sq = 0;
  for (int i = 0; i < WINDOW; i++) { float d = buf[i] - mean; sq += d * d; }
  meanOut = adcToVolts(mean);
  return adcToVolts(sqrt(sq / WINDOW));
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_RPM, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_RPM), onPulse, FALLING);
  delay(300);
  currentZero = readAverageVolts(PIN_CURRENT, 500);   // zero-current calibration
  Serial.println(F("# sensor_node ready"));
  lastRpmTime = millis();
}

void loop() {
  unsigned long now = millis();
  if (now - lastSend < SAMPLE_MS) return;
  lastSend = now;

  // Temperature
  float temperature = readAverageVolts(PIN_TEMP, 20) / LM35_V_PER_C;

  // Vibration (g RMS)
  float vibMean;
  float vibration = readAcRms(PIN_VIB, vibMean) / ADXL_V_PER_G;

  // Current (A RMS for AC motors; for DC motors use the mean instead, see below)
  float curMean;
  float curRms = readAcRms(PIN_CURRENT, curMean) / ACS712_V_PER_A;
  float curDc  = fabs(curMean - currentZero) / ACS712_V_PER_A;
  float current = max(curRms, curDc);

  // Supply voltage
  float voltage = readAverageVolts(PIN_VOLTAGE, 20) * VOLTAGE_RATIO;

  // RPM
  noInterrupts();
  unsigned long pulses = pulseCount;
  pulseCount = 0;
  interrupts();
  unsigned long dt = now - lastRpmTime;
  lastRpmTime = now;
  float rpm = dt > 0 ? (pulses * 60000.0) / (dt * PULSES_PER_REV) : 0;

  Serial.print(F("{\"temperature\":")); Serial.print(temperature, 2);
  Serial.print(F(",\"vibration\":"));   Serial.print(vibration, 3);
  Serial.print(F(",\"current\":"));     Serial.print(current, 3);
  Serial.print(F(",\"voltage\":"));     Serial.print(voltage, 3);
  Serial.print(F(",\"rpm\":"));         Serial.print(rpm, 1);
  Serial.println(F("}"));
}
