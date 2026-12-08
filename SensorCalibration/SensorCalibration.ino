// IR sensor calibration for the TTGO (Sharp GP2Y0A41SK0F / GP2D120X, 4-30 cm).
// Upload to a TTGO with its sensor mounted on the model, open the Serial Monitor at 115200 baud
// with "Newline" line ending, and type commands:
//
//   <cm>   e.g. "10" or "12.5": put the bike prop at that distance from the sensor's front face,
//          then send the number; it takes ~2 s of readings and records the point
//   e      "empty": nothing in the lane; records what the sensor sees on the bare model
//   l      live mV readout, to check aim and noise (send anything to stop)
//   u      undo the last point
//   p      print the recorded points
//   f      fit distance = a * V^b to the points and show the error at each one
//   r      print the full report to copy back (MAC, points, empty reading, fit)
//   m      print this board's MAC again
//
// Nothing is saved on the board: copy the "r" report before unplugging.

#include <Arduino.h>
#include <esp_mac.h> // the MAC address identifies the board

const uint8_t SENSOR_PIN = 34;
const int SAMPLES = 100;                 // per point
const unsigned long SAMPLE_GAP_MS = 20;  // 100 x 20 ms = 2 s, several sensor refreshes
const int MAX_POINTS = 40;

struct Point {
    float cm;
    int median_mv;
    float sd_mv;
    int min_mv, max_mv;
};

Point points[MAX_POINTS];
int n_points = 0;
bool have_empty = false;
Point empty_reading;

float fit_a = NAN, fit_b = NAN;

// The Wi-Fi station MAC, read from the chip. WiFi.macAddress() can return all zeros on
// ESP32 core 3.x when Wi-Fi isn't connected; esp_read_mac() works at any time.
String board_mac() {
    uint8_t m[6];
    esp_read_mac(m, ESP_MAC_WIFI_STA);
    char buf[18];
    snprintf(buf, sizeof buf, "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
    return String(buf);
}

int compare_int(const void* a, const void* b) {
    return *(const int*)a - *(const int*)b;
}

Point measure(float cm) {
    static int mv[SAMPLES];
    for (int i = 0; i < SAMPLES; i++) {
        mv[i] = analogReadMilliVolts(SENSOR_PIN);
        delay(SAMPLE_GAP_MS);
    }
    qsort(mv, SAMPLES, sizeof(int), compare_int);
    double sum = 0, sum_sq = 0;
    for (int i = 0; i < SAMPLES; i++) { sum += mv[i]; sum_sq += (double)mv[i] * mv[i]; }
    double mean = sum / SAMPLES;
    Point p;
    p.cm = cm;
    p.median_mv = mv[SAMPLES / 2];
    p.sd_mv = sqrt(max(0.0, sum_sq / SAMPLES - mean * mean));
    p.min_mv = mv[0];
    p.max_mv = mv[SAMPLES - 1];
    return p;
}

void print_point(const char* tag, const Point& p) {
    Serial.printf("%s,%.1f,%d,%.1f,%d,%d\n", tag, p.cm, p.median_mv, p.sd_mv, p.min_mv, p.max_mv);
}

void print_points() {
    Serial.println("# POINT,cm,median_mV,sd_mV,min_mV,max_mV");
    for (int i = 0; i < n_points; i++) print_point("POINT", points[i]);
    if (have_empty) print_point("EMPTY", empty_reading);
}

// Least squares on ln(cm) = ln(a) + b * ln(V)
bool fit() {
    int n = 0;
    double sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (int i = 0; i < n_points; i++) {
        if (points[i].median_mv <= 0) continue;
        double x = log(points[i].median_mv / 1000.0), y = log(points[i].cm);
        sx += x; sy += y; sxx += x * x; sxy += x * y; n++;
    }
    if (n < 3 || n * sxx - sx * sx == 0) {
        Serial.println("Need at least 3 points with a signal to fit.");
        return false;
    }
    fit_b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    fit_a = exp((sy - fit_b * sx) / n);
    return true;
}

void print_fit() {
    if (!fit()) return;
    Serial.printf("FIT,a=%.4f,b=%.4f   (distance_cm = a * V^b)\n", fit_a, fit_b);
    Serial.println("# CHECK,cm,predicted_cm,error_cm");
    double worst = 0;
    for (int i = 0; i < n_points; i++) {
        float predicted = fit_a * pow(points[i].median_mv / 1000.0, fit_b);
        float err = predicted - points[i].cm;
        worst = max(worst, (double)fabs(err));
        Serial.printf("CHECK,%.1f,%.1f,%+.1f\n", points[i].cm, predicted, err);
    }
    Serial.printf("Worst error: %.1f cm\n", worst);
    if (have_empty) {
        Serial.printf("Empty lane reads as %.1f cm with this fit\n",
                      fit_a * pow(max(empty_reading.median_mv, 1) / 1000.0, fit_b));
    }
}

void print_help() {
    Serial.println("Commands: <cm> record a point | e empty lane | l live | u undo | p points | f fit | r report | m MAC");
}

void live() {
    Serial.println("Live mV (median of 9, every 200 ms). Send anything to stop.");
    while (Serial.available()) Serial.read();
    int mv[9];
    while (!Serial.available()) {
        for (int i = 0; i < 9; i++) { mv[i] = analogReadMilliVolts(SENSOR_PIN); delay(20); }
        qsort(mv, 9, sizeof(int), compare_int);
        Serial.printf("LIVE,%d mV\n", mv[4]);
    }
    while (Serial.available()) Serial.read();
}

void handle(String cmd) {
    cmd.trim();
    if (cmd.length() == 0) return;
    char c = tolower(cmd[0]);

    if (isdigit(c)) {
        float cm = cmd.toFloat();
        if (cm <= 0 || cm > 100) { Serial.println("Distance must be in cm, 0-100."); return; }
        if (n_points >= MAX_POINTS) { Serial.println("Too many points; undo some first."); return; }
        Serial.printf("Measuring %.1f cm, hold still...\n", cm);
        points[n_points] = measure(cm);
        print_point("POINT", points[n_points]);
        if (points[n_points].sd_mv > 50) Serial.println("  (noisy: check the prop is steady and in the beam)");
        n_points++;
    } else if (c == 'e') {
        Serial.println("Measuring the empty lane, keep hands out of the beam...");
        empty_reading = measure(0);
        have_empty = true;
        print_point("EMPTY", empty_reading);
    } else if (c == 'l') {
        live();
    } else if (c == 'u') {
        if (n_points > 0) { n_points--; Serial.printf("Removed %.1f cm\n", points[n_points].cm); }
    } else if (c == 'p') {
        print_points();
    } else if (c == 'f') {
        print_fit();
    } else if (c == 'r') {
        Serial.println("===== REPORT (copy from here) =====");
        Serial.printf("MAC,%s\n", board_mac().c_str());
        print_points();
        print_fit();
        Serial.println("===== END REPORT =====");
    } else if (c == 'm') {
        Serial.printf("MAC,%s\n", board_mac().c_str());
    } else {
        print_help();
    }
}

void setup() {
    Serial.begin(115200);
    delay(500);
    analogSetPinAttenuation(SENSOR_PIN, ADC_11db); // same 0-3.1 V range as the main sketch
    Serial.printf("\nSensor calibration, GPIO %u. Board MAC: %s\n", SENSOR_PIN, board_mac().c_str());
    print_help();
}

void loop() {
    if (Serial.available()) handle(Serial.readStringUntil('\n'));
}
