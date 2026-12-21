// Citerne 40 000 L - Arduino Yun + AJ-SR04M -> envoi HTTP vers le dashboard
#include <Bridge.h>
#include <Process.h>
#include <math.h>

// ================= RESEAU =================
const char* API_URL = "https://citerne-dashboard.onrender.com/api/v1/mesures";
const char* CLE_CAPTEUR = "COLLER_LA_CLE_ICI";  // generee dans l'appli (carte de la cuve)
const unsigned long PERIODE_ENVOI = 60000UL; // 1 envoi / minute

// ================= PARAMETRES CITERNE =================
const int TRIG_PIN = 7;
const int ECHO_PIN = 8;

const double D_CUVE = 2.50;
const double R      = D_CUVE / 2.0;
const double L      = 9.00;
const double V_NOM  = 40000.0;
const double H_VIDE = 2.26;

// ================= CALIBRATION =================
const double TEMP_C    = 28.0;
const bool   COMP_TEMP = true;
const double OFFSET_M  = 0.000;
const int    NB_MES    = 15;

const double FULL_GEO = M_PI * R * R * L * 1000.0;
const double COEF     = V_NOM / FULL_GEO;

unsigned long dernierEnvoi = 0;
double ecartMes = 0;

double volumeGeo(double h) {
  if (h <= 0)      return 0.0;
  if (h >= D_CUVE) return FULL_GEO;
  double alpha = 2.0 * acos((R - h) / R);
  return (R * R / 2.0) * (alpha - sin(alpha)) * L * 1000.0;
}

double vitesseSon() { return COMP_TEMP ? (331.3 + 0.606 * TEMP_C) : 343.0; }

double mesureDistance() {
  digitalWrite(TRIG_PIN, LOW);  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH); delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long duree = pulseIn(ECHO_PIN, HIGH, 30000);
  if (duree == 0) return -1;
  return duree * 1e-6 * vitesseSon() / 2.0;
}

double mesureMediane() {
  double tab[NB_MES]; int n = 0;
  for (int i = 0; i < NB_MES; i++) {
    double d = mesureDistance();
    if (d > 0) tab[n++] = d;
    delay(60);
  }
  if (n < NB_MES / 2) return -1;
  for (int i = 1; i < n; i++) {
    double x = tab[i]; int j = i - 1;
    while (j >= 0 && tab[j] > x) { tab[j + 1] = tab[j]; j--; }
    tab[j + 1] = x;
  }
  ecartMes = tab[(n * 3) / 4] - tab[n / 4];   // dispersion (interquartile) en m
  return tab[n / 2];
}

// Envoi via curl (cote Linux du Yun). Le serveur calcule niveau et volume. Retourne true si HTTP 2xx.
// TLS verifie (pas de -k) : si "HTTP 000", installer les certificats sur le Yun : opkg update && opkg install ca-certificates
bool envoyer(double dMm, double ecartMm) {
  String json = "{\"distance_mm\":" + String(dMm, 1) + ",\"ecart_mm\":" + String(ecartMm, 1) +
                ",\"temp_c\":" + String(TEMP_C, 1) + "}";
  Process p;
  p.begin("curl");
  p.addParameter("-s");
  p.addParameter("-m"); p.addParameter("60");          // Render gratuit : reveil lent
  p.addParameter("-o"); p.addParameter("/dev/null");
  p.addParameter("-w"); p.addParameter("%{http_code}");
  p.addParameter("-H"); p.addParameter("Content-Type: application/json");
  p.addParameter("-H"); p.addParameter(String("Authorization: Bearer ") + CLE_CAPTEUR);
  p.addParameter("-d"); p.addParameter(json);
  p.addParameter(API_URL);
  p.run();
  String code;
  while (p.available()) code += (char)p.read();
  Serial.print("Envoi -> HTTP "); Serial.println(code);
  return code.startsWith("20");
}

void setup() {
  Serial.begin(9600);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  Bridge.begin();                 // ~3 s, attend le cote Linux
  Serial.println("Bridge OK");
}

void loop() {
  double d = mesureMediane();
  if (d < 0) { Serial.println("Pas d'echo / hors portee"); delay(1000); return; }

  d += OFFSET_M;
  if (d > H_VIDE + 0.05) {
    Serial.print("Distance invalide : "); Serial.println(d, 3);
    delay(1000); return;
  }

  double h = H_VIDE - d;
  if (h < 0) h = 0;
  if (h > D_CUVE) h = D_CUVE;

  double vNom    = volumeGeo(h) * COEF;
  double pct     = vNom / V_NOM * 100.0;
  double largeur = 2.0 * sqrt(h * (D_CUVE - h));
  double lParCm  = largeur * L * 0.01 * 1000.0 * COEF;

  Serial.print("d="); Serial.print(d, 3);
  Serial.print(" h="); Serial.print(h * 100.0, 1);
  Serial.print(" V="); Serial.print(vNom, 0);
  Serial.print(" L "); Serial.print(pct, 1); Serial.println(" %");

  if (dernierEnvoi == 0 || millis() - dernierEnvoi >= PERIODE_ENVOI) {
    envoyer(d * 1000.0, ecartMes * 1000.0);
    dernierEnvoi = millis();
  }
  delay(1000);
}
