// Capteur de cuve - ESP32 + AJ-SR04M -> appli "Suivi des cuves"
// La carte envoie seulement la distance capteur -> liquide (mm), en HTTPS.
// Le serveur calcule hauteur, litres et % selon la forme de la cuve (reglee dans l'appli).
// Meme code pour toutes les cuves : seule la CLE change.
//
// Cablage AJ-SR04M : VCC -> 5V (VIN), GND -> GND, TRIG -> GPIO 2 (D2),
//   ECHO -> GPIO 4 (D4) via un PONT DIVISEUR (1 kOhm en serie + 2 kOhm vers GND) :
//   l'ECHO sort en 5 V, l'ESP32 n'accepte que 3,3 V.
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// ================= A REMPLIR =================
const char* WIFI_SSID   = "MON_WIFI";
const char* WIFI_MDP    = "MOT_DE_PASSE_WIFI";
const char* API_URL     = "https://citerne-dashboard.onrender.com/api/v1/mesures";
const char* CLE_CAPTEUR = "COLLER_LA_CLE_ICI";   // generee dans l'appli (toucher la cuve > Creer la cle capteur)
const unsigned long PERIODE_ENVOI = 60000UL;     // 1 envoi / minute (5000UL pour les essais)
const unsigned long PERIODE_RAPIDE = 5000UL;     // apres un grand saut : le serveur attend 3 mesures d'accord

// ================= CAPTEUR =================
const int TRIG_PIN = 2;
const int ECHO_PIN = 4;
const float TEMP_C = 28.0;   // temperature de l'air dans la cuve (vitesse du son)
const int NB_MES = 15;       // mesures par envoi (on garde la mediane)

// Certificats racine (Let's Encrypt + Google) : la connexion HTTPS est verifiee.
const char* CA_RACINES =
"-----BEGIN CERTIFICATE-----\n"
"MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw\n"
"TzELMAkGA1UEBhMCVVMxKTAnBgNVBAoTIEludGVybmV0IFNlY3VyaXR5IFJlc2Vh\n"
"cmNoIEdyb3VwMRUwEwYDVQQDEwxJU1JHIFJvb3QgWDEwHhcNMTUwNjA0MTEwNDM4\n"
"WhcNMzUwNjA0MTEwNDM4WjBPMQswCQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJu\n"
"ZXQgU2VjdXJpdHkgUmVzZWFyY2ggR3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBY\n"
"MTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAK3oJHP0FDfzm54rVygc\n"
"h77ct984kIxuPOZXoHj3dcKi/vVqbvYATyjb3miGbESTtrFj/RQSa78f0uoxmyF+\n"
"0TM8ukj13Xnfs7j/EvEhmkvBioZxaUpmZmyPfjxwv60pIgbz5MDmgK7iS4+3mX6U\n"
"A5/TR5d8mUgjU+g4rk8Kb4Mu0UlXjIB0ttov0DiNewNwIRt18jA8+o+u3dpjq+sW\n"
"T8KOEUt+zwvo/7V3LvSye0rgTBIlDHCNAymg4VMk7BPZ7hm/ELNKjD+Jo2FR3qyH\n"
"B5T0Y3HsLuJvW5iB4YlcNHlsdu87kGJ55tukmi8mxdAQ4Q7e2RCOFvu396j3x+UC\n"
"B5iPNgiV5+I3lg02dZ77DnKxHZu8A/lJBdiB3QW0KtZB6awBdpUKD9jf1b0SHzUv\n"
"KBds0pjBqAlkd25HN7rOrFleaJ1/ctaJxQZBKT5ZPt0m9STJEadao0xAH0ahmbWn\n"
"OlFuhjuefXKnEgV4We0+UXgVCwOPjdAvBbI+e0ocS3MFEvzG6uBQE3xDk3SzynTn\n"
"jh8BCNAw1FtxNrQHusEwMFxIt4I7mKZ9YIqioymCzLq9gwQbooMDQaHWBfEbwrbw\n"
"qHyGO0aoSCqI3Haadr8faqU9GY/rOPNk3sgrDQoo//fb4hVC1CLQJ13hef4Y53CI\n"
"rU7m2Ys6xt0nUW7/vGT1M0NPAgMBAAGjQjBAMA4GA1UdDwEB/wQEAwIBBjAPBgNV\n"
"HRMBAf8EBTADAQH/MB0GA1UdDgQWBBR5tFnme7bl5AFzgAiIyBpY9umbbjANBgkq\n"
"hkiG9w0BAQsFAAOCAgEAVR9YqbyyqFDQDLHYGmkgJykIrGF1XIpu+ILlaS/V9lZL\n"
"ubhzEFnTIZd+50xx+7LSYK05qAvqFyFWhfFQDlnrzuBZ6brJFe+GnY+EgPbk6ZGQ\n"
"3BebYhtF8GaV0nxvwuo77x/Py9auJ/GpsMiu/X1+mvoiBOv/2X/qkSsisRcOj/KK\n"
"NFtY2PwByVS5uCbMiogziUwthDyC3+6WVwW6LLv3xLfHTjuCvjHIInNzktHCgKQ5\n"
"ORAzI4JMPJ+GslWYHb4phowim57iaztXOoJwTdwJx4nLCgdNbOhdjsnvzqvHu7Ur\n"
"TkXWStAmzOVyyghqpZXjFaH3pO3JLF+l+/+sKAIuvtd7u+Nxe5AW0wdeRlN8NwdC\n"
"jNPElpzVmbUq4JUagEiuTDkHzsxHpFKVK7q4+63SM1N95R1NbdWhscdCb+ZAJzVc\n"
"oyi3B43njTOQ5yOf+1CceWxG1bQVs5ZufpsMljq4Ui0/1lvh+wjChP4kqKOJ2qxq\n"
"4RgqsahDYVvTH9w7jXbyLeiNdd8XM2w9U/t7y0Ff/9yi0GE44Za4rF2LN9d11TPA\n"
"mRGunUHBcnWEvgJBQl9nJEiU0Zsnvgc/ubhPgXRR4Xq37Z0j4r7g1SgEEzwxA57d\n"
"emyPxgcYxn/eR44/KJ4EBs+lVDR3veyJm+kXQ99b21/+jh5Xos1AnX5iItreGCc=\n"
"-----END CERTIFICATE-----\n"
"-----BEGIN CERTIFICATE-----\n"
"MIIFVzCCAz+gAwIBAgINAgPlk28xsBNJiGuiFzANBgkqhkiG9w0BAQwFADBHMQsw\n"
"CQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEU\n"
"MBIGA1UEAxMLR1RTIFJvb3QgUjEwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAw\n"
"MDAwWjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZp\n"
"Y2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjEwggIiMA0GCSqGSIb3DQEBAQUA\n"
"A4ICDwAwggIKAoICAQC2EQKLHuOhd5s73L+UPreVp0A8of2C+X0yBoJx9vaMf/vo\n"
"27xqLpeXo4xL+Sv2sfnOhB2x+cWX3u+58qPpvBKJXqeqUqv4IyfLpLGcY9vXmX7w\n"
"Cl7raKb0xlpHDU0QM+NOsROjyBhsS+z8CZDfnWQpJSMHobTSPS5g4M/SCYe7zUjw\n"
"TcLCeoiKu7rPWRnWr4+wB7CeMfGCwcDfLqZtbBkOtdh+JhpFAz2weaSUKK0Pfybl\n"
"qAj+lug8aJRT7oM6iCsVlgmy4HqMLnXWnOunVmSPlk9orj2XwoSPwLxAwAtcvfaH\n"
"szVsrBhQf4TgTM2S0yDpM7xSma8ytSmzJSq0SPly4cpk9+aCEI3oncKKiPo4Zor8\n"
"Y/kB+Xj9e1x3+naH+uzfsQ55lVe0vSbv1gHR6xYKu44LtcXFilWr06zqkUspzBmk\n"
"MiVOKvFlRNACzqrOSbTqn3yDsEB750Orp2yjj32JgfpMpf/VjsPOS+C12LOORc92\n"
"wO1AK/1TD7Cn1TsNsYqiA94xrcx36m97PtbfkSIS5r762DL8EGMUUXLeXdYWk70p\n"
"aDPvOmbsB4om3xPXV2V4J95eSRQAogB/mqghtqmxlbCluQ0WEdrHbEg8QOB+DVrN\n"
"VjzRlwW5y0vtOUucxD/SVRNuJLDWcfr0wbrM7Rv1/oFB2ACYPTrIrnqYNxgFlQID\n"
"AQABo0IwQDAOBgNVHQ8BAf8EBAMCAYYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4E\n"
"FgQU5K8rJnEaK0gnhS9SZizv8IkTcT4wDQYJKoZIhvcNAQEMBQADggIBAJ+qQibb\n"
"C5u+/x6Wki4+omVKapi6Ist9wTrYggoGxval3sBOh2Z5ofmmWJyq+bXmYOfg6LEe\n"
"QkEzCzc9zolwFcq1JKjPa7XSQCGYzyI0zzvFIoTgxQ6KfF2I5DUkzps+GlQebtuy\n"
"h6f88/qBVRRiClmpIgUxPoLW7ttXNLwzldMXG+gnoot7TiYaelpkttGsN/H9oPM4\n"
"7HLwEXWdyzRSjeZ2axfG34arJ45JK3VmgRAhpuo+9K4l/3wV3s6MJT/KYnAK9y8J\n"
"ZgfIPxz88NtFMN9iiMG1D53Dn0reWVlHxYciNuaCp+0KueIHoI17eko8cdLiA6Ef\n"
"MgfdG+RCzgwARWGAtQsgWSl4vflVy2PFPEz0tv/bal8xa5meLMFrUKTX5hgUvYU/\n"
"Z6tGn6D/Qqc6f1zLXbBwHSs09dR2CQzreExZBfMzQsNhFRAbd03OIozUhfJFfbdT\n"
"6u9AWpQKXCBfTkBdYiJ23//OYb2MI3jSNwLgjt7RETeJ9r/tSQdirpLsQBqvFAnZ\n"
"0E6yove+7u7Y/9waLd64NnHi/Hm3lCXRSHNboTXns5lndcEZOitHTtNCjv0xyBZm\n"
"2tIMPNuzjsmhDYAPexZ3FL//2wmUspO8IFgV6dtxQ/PeEMMA3KgqlbbC1j+Qa3bb\n"
"bP6MvPJwNQzcmRk13NfIRmPVNnGuV/u3gm3c\n"
"-----END CERTIFICATE-----\n"
"-----BEGIN CERTIFICATE-----\n"
"MIICCTCCAY6gAwIBAgINAgPlwGjvYxqccpBQUjAKBggqhkjOPQQDAzBHMQswCQYD\n"
"VQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIG\n"
"A1UEAxMLR1RTIFJvb3QgUjQwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAw\n"
"WjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2Vz\n"
"IExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwdjAQBgcqhkjOPQIBBgUrgQQAIgNi\n"
"AATzdHOnaItgrkO4NcWBMHtLSZ37wWHO5t5GvWvVYRg1rkDdc/eJkTBa6zzuhXyi\n"
"QHY7qca4R9gq55KRanPpsXI5nymfopjTX15YhmUPoYRlBtHci8nHc8iMai/lxKvR\n"
"HYqjQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQW\n"
"BBSATNbrdP9JNqPV2Py1PsVq8JQdjDAKBggqhkjOPQQDAwNpADBmAjEA6ED/g94D\n"
"9J+uHXqnLrmvT/aDHQ4thQEd0dlq7A/Cr8deVl5c1RxYIigL9zC2L7F8AjEA8GE8\n"
"p/SgguMh1YQdc4acLa/KNJvxn7kjNuK8YAOdgLOaVsjh4rsUecrNIdSUtUlD\n"
"-----END CERTIFICATE-----\n";

unsigned long dernierEnvoi = 0;
unsigned long attente = PERIODE_ENVOI;

float mesureDistance() {   // en m, -1 si pas d'echo
  digitalWrite(TRIG_PIN, LOW);  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH); delayMicroseconds(20);   // AJ-SR04M : impulsion >= 10 us
  digitalWrite(TRIG_PIN, LOW);
  unsigned long duree = pulseIn(ECHO_PIN, HIGH, 40000);
  if (duree == 0) return -1;
  return duree * 1e-6 * (331.3 + 0.606 * TEMP_C) / 2.0;
}

// Mediane de NB_MES mesures ; ecart = dispersion (interquartile) en m
float mesureMediane(float &ecart) {
  float t[NB_MES]; int n = 0;
  for (int i = 0; i < NB_MES; i++) { float d = mesureDistance(); if (d > 0) t[n++] = d; delay(70); }
  if (n < NB_MES / 2) return -1;
  for (int i = 1; i < n; i++) { float x = t[i]; int j = i - 1; while (j >= 0 && t[j] > x) { t[j + 1] = t[j]; j--; } t[j + 1] = x; }
  ecart = t[(n * 3) / 4] - t[n / 4];
  return t[n / 2];
}

int raisonDeco = 0;
void onWifi(WiFiEvent_t e, WiFiEventInfo_t i) {
  if (e == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) raisonDeco = i.wifi_sta_disconnected.reason;
}

// Meme methode que le test WiFi qui a marche : on repart de zero a chaque essai.
void connecterWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.print("WiFi...");
  
  WiFi.disconnect(true);
  delay(300);
  raisonDeco = 0;
  WiFi.begin(WIFI_SSID, WIFI_MDP);
  for (int i = 0; i < 30 && WiFi.status() != WL_CONNECTED; i++) { delay(500); Serial.print("."); }
  if (WiFi.status() == WL_CONNECTED) Serial.println(" OK " + WiFi.localIP().toString());
  else Serial.printf(" echec, raison %d\n", raisonDeco);
}

// Envoie le JSON au serveur ; renvoie le code HTTP (0 = pas de reseau) et la reponse.
int poster(const String& json, String& reponse) {
  connecterWifi();
  if (WiFi.status() != WL_CONNECTED) return 0;
  WiFiClientSecure client;
  client.setCACert(CA_RACINES);
  HTTPClient http;
  http.setTimeout(60000);                 // Render gratuit : reveil lent
  if (!http.begin(client, API_URL)) return 0;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", String("Bearer ") + CLE_CAPTEUR);
  int code = http.POST(json);
  // 201 = enregistree, 202 = recue mais pas enregistree, 401 = mauvaise cle, 422 = distance hors cuve
  Serial.printf("Envoi -> HTTP %d\n", code);
  reponse = code > 0 ? http.getString() : String();
  if (code != 201) Serial.println(reponse);
  http.end();
  return code;
}

void setup() {
  Serial.begin(115200);
  delay(1000);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.onEvent(onWifi);
  connecterWifi();
}

void loop() {
  if (dernierEnvoi != 0 && millis() - dernierEnvoi < attente) { delay(200); return; }
  unsigned long debut = millis();   // la periode compte depuis le debut de la mesure
  float ecart = 0, d = -1;
  for (int essai = 0; essai < 3 && d < 0; essai++) {
    if (essai) delay(1000);
    d = mesureMediane(ecart);
  }
  String json, reponse;
  if (d < 0) {   // la carte previent quand meme : allumee, mais le capteur ne voit rien
    Serial.println("Pas d'echo / hors portee");
    json = "{\"echo\":false}";
  } else {
    Serial.printf("d = %.1f mm\n", d * 1000.0);
    json = "{\"distance_mm\":" + String(d * 1000.0, 1) + ",\"ecart_mm\":" + String(ecart * 1000.0, 1) +
           ",\"temp_c\":" + String(TEMP_C, 1) + "}";
  }
  int code = poster(json, reponse);
  attente = (code == 202 && reponse.indexOf("\"saut\"") >= 0) ? PERIODE_RAPIDE : PERIODE_ENVOI;
  dernierEnvoi = debut;
}
