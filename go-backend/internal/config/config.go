package config

import (
	"os"
	"path/filepath"
)

type Config struct {
	Addr        string
	DBType      string
	DBPath      string
	DatabaseURL string
	JWTSecret   string
	LogDir      string
	// StatusThemesDir holds the status page themes the admin installs;
	// next to the database by default, so it is kept with the data volume.
	StatusThemesDir string
	// DecoyTemplatesDir holds user-uploaded Reality static decoy site templates.
	DecoyTemplatesDir string
	// GeoIPCountryDB is the country database used to detect where nodes are.
	// Empty: the panel downloads DB-IP's free database next to the database
	// and refreshes it monthly. A path: the admin's own file, used as is.
	// "off": no detection.
	GeoIPCountryDB string
}

func defaultDBPath() string {
	const vpsosoPath = "/app/data/vpsoso-box.db"
	const legacyPath = "/app/data/gost.db"
	if _, err := os.Stat(vpsosoPath); err == nil {
		return vpsosoPath
	}
	if _, err := os.Stat(legacyPath); err == nil {
		return legacyPath
	}
	return vpsosoPath
}

func FromEnv() Config {
	cfg := Config{
		Addr:        getEnv("SERVER_ADDR", ":6365"),
		DBType:      getEnv("DB_TYPE", "sqlite"),
		DBPath:      getEnv("DB_PATH", defaultDBPath()),
		DatabaseURL: getEnv("DATABASE_URL", ""),
		JWTSecret:   getEnv("JWT_SECRET", ""),
		LogDir:      getEnv("LOG_DIR", "/app/logs"),
	}
	cfg.StatusThemesDir = getEnv("STATUS_THEMES_DIR", filepath.Join(filepath.Dir(cfg.DBPath), "themes"))
	cfg.DecoyTemplatesDir = getEnv("DECOY_TEMPLATES_DIR", filepath.Join(filepath.Dir(cfg.DBPath), "decoy-templates"))
	cfg.GeoIPCountryDB = getEnv("GEOIP_COUNTRY_DB", "")

	return cfg
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
