param(
    [ValidateSet("up", "down", "status", "logs")]
    [string]$Action = "up"
)

$ErrorActionPreference = "Stop"
$ComposeFile = Join-Path $PSScriptRoot "..\docker\docker-compose.yml"

switch ($Action) {
    "up" {
        docker compose -f $ComposeFile up -d
    }
    "down" {
        docker compose -f $ComposeFile down
    }
    "status" {
        docker compose -f $ComposeFile ps
    }
    "logs" {
        docker compose -f $ComposeFile logs -f --tail=100
    }
}
