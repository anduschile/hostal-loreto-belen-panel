<#
.SYNOPSIS
  Respaldo lógico del proyecto Supabase del hostal (solo lectura sobre la base). Windows + herramientas cliente de PostgreSQL 17.

.DESCRIPTION
  Genera, FUERA del repositorio y con acceso restringido al usuario actual:
    01_proyecto_public-auth-storage.dump   pg_dump -Fc de los esquemas public, auth, storage y supabase_migrations
                                           (proyecto COMPARTIDO completo: incluye las otras apps; con permisos/ACL, políticas RLS,
                                           funciones, triggers, índices, restricciones y usuarios de autenticación).
    02_hostal_tablas.dump                  pg_dump -Fc solo de las tablas public.hostal_* (respaldo específico del hostal).
    03_esquema_public.sql                  esquema legible de public: funciones, triggers, políticas, GRANTs.
    04_permisos_funciones.txt              ACL de funciones de public y privilegios por defecto.
    05_conteos.txt                         filas por tabla hostal_*, auth.users y storage.objects (para verificar la restauración).
    06_storage_menu-photos\                archivos del bucket público menu-photos (único bucket del hostal).
    MANIFEST.json                          versiones de herramientas, fecha y SHA-256 de cada archivo.

  NO incluye (infraestructura gestionada por Supabase o secretos): vault, realtime, pg_cron (la definición del job contiene un token),
  claves JWT, secretos de Edge Functions, variables de Vercel, y el código de las Edge Functions.

  La contraseña de la base se pide de forma interactiva, se usa solo en memoria (PGPASSWORD del proceso) y no se guarda ni se muestra.
  No usa Docker. No modifica la base: solo pg_dump y SELECT.

.PARAMETER DbHost   Host del "Session pooler" (Dashboard > Connect). La conexión directa db.<ref>.supabase.co suele requerir IPv6.
.PARAMETER DbUser   Usuario del pooler: postgres.<ref>
.EXAMPLE
  .\respaldo-hostal.ps1 -DbHost <host-del-pooler> -DbUser postgres.khryuvmashcqwsuhhsdd -Cifrar
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DbHost,
    [Parameter(Mandatory)][string]$DbUser,
    [int]$Port = 5432,
    [string]$DbName = 'postgres',
    [string]$Destino = (Join-Path $env:USERPROFILE 'Respaldos-Hostal'),
    [string]$RefEsperada = 'khryuvmashcqwsuhhsdd',
    [switch]$Cifrar
)
$ErrorActionPreference = 'Stop'

function Invoke-Native([string]$exe, [string[]]$argList) {
    & $exe @argList
    if ($LASTEXITCODE -ne 0) { throw "$exe terminó con código $LASTEXITCODE" }
}

# 1) Proyecto correcto
if (-not $DbUser.EndsWith(".$RefEsperada")) { throw "El usuario debe terminar en .$RefEsperada (proyecto del hostal). Abortado." }

# 2) Herramientas
foreach ($t in 'pg_dump', 'psql', 'pg_restore') { if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { throw "Falta $t en el PATH." } }
# gpg: puede no estar en el PATH de PowerShell (p. ej. solo en Git\usr\bin). Se resuelve ANTES de respaldar.
$gpgExe = $null
if ($Cifrar) {
    $c = Get-Command gpg -ErrorAction SilentlyContinue
    if ($c) { $gpgExe = $c.Source }
    else {
        foreach ($cand in "$env:ProgramFiles\Git\usr\bin\gpg.exe", "${env:ProgramFiles(x86)}\GnuPG\bin\gpg.exe", "$env:ProgramFiles\GnuPG\bin\gpg.exe") { if (Test-Path $cand) { $gpgExe = $cand; break } }
    }
    if (-not $gpgExe) { throw 'Se pidió -Cifrar pero no se encontró gpg. Abortado antes de respaldar.' }
    Write-Host "gpg: $gpgExe"
}
$pgVer = (& pg_dump --version)
if ($pgVer -notmatch '\) (\d+)\.' -or [int]$Matches[1] -lt 17) { throw "Se necesita pg_dump >= 17 (el servidor es PostgreSQL 17). Encontrado: $pgVer" }

# 3) Contraseña (solo en memoria) y comprobación previa con psql: MISMO mecanismo que usará pg_dump
#    (PGPASSWORD del proceso + -w para que nunca pida contraseña por su cuenta). Se hace ANTES de crear carpetas.
function ConvertTo-PlainSecret([securestring]$s) {
    $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
$conn = @('-h', $DbHost, '-p', "$Port", '-U', $DbUser, '-d', $DbName, '-w')
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$out = Join-Path $Destino "hostal_$stamp"
$pwdOk = $false
try {
    $env:PGSSLMODE = 'require'
    for ($intento = 1; $intento -le 3 -and -not $pwdOk; $intento++) {
        $sec = Read-Host "Contraseña de la base ($DbUser) [intento $intento/3]" -AsSecureString
        $plano = ConvertTo-PlainSecret $sec
        $recortada = $plano.Trim()
        if ($recortada.Length -ne $plano.Length) {
            Write-Host "Aviso: se eliminaron $($plano.Length - $recortada.Length) espacio(s)/salto(s) al inicio o final de lo pegado."
        }
        if ($recortada.Length -eq 0) { Write-Host 'Contraseña vacía.'; continue }
        $env:PGPASSWORD = $recortada
        $plano = $null; $recortada = $null
        # Misma conexión y mecanismo que pg_dump; la salida de error de psql no incluye la contraseña.
        $r = & psql @conn -At -c 'select current_user' 2>&1
        if ($LASTEXITCODE -eq 0) { $pwdOk = $true; Write-Host "Conexión comprobada (current_user = $r)." }
        else {
            Write-Host "Falló la comprobación previa: $($r -join ' ')"
            Write-Host 'Si pegó la contraseña y falla, pruebe escribirla a mano o revise caracteres no ASCII (libpq en Windows los lee con la página de códigos ANSI).'
        }
    }
    if (-not $pwdOk) { throw 'No se pudo autenticar con psql usando el mismo mecanismo que pg_dump. No se creó ningún archivo. Abortado.' }

    # 4) Destino fuera de Git y protegido (solo tras autenticar)
    New-Item -ItemType Directory -Force -Path $out | Out-Null
    $inRepo = $false
    try { & git -C $out rev-parse --is-inside-work-tree 2>$null | Out-Null; $inRepo = ($LASTEXITCODE -eq 0) } catch { $inRepo = $false }
    if ($inRepo) { throw "El destino está dentro de un repositorio Git: $out" }
    & icacls $Destino /inheritance:r | Out-Null
    & icacls $Destino /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null

    Write-Host '[1/6] Proyecto completo (public, auth, storage, supabase_migrations)...'
    Invoke-Native pg_dump ($conn + @('-Fc', '--no-owner', '-n', 'public', '-n', 'auth', '-n', 'storage', '-n', 'supabase_migrations', '-f', (Join-Path $out '01_proyecto_public-auth-storage.dump')))

    Write-Host '[2/6] Tablas del hostal...'
    Invoke-Native pg_dump ($conn + @('-Fc', '--no-owner', '-n', 'public', '-t', 'public.hostal_*', '-f', (Join-Path $out '02_hostal_tablas.dump')))

    Write-Host '[3/6] Esquema legible de public...'
    Invoke-Native pg_dump ($conn + @('--schema-only', '--no-owner', '-n', 'public', '-f', (Join-Path $out '03_esquema_public.sql')))

    Write-Host '[4/6] Permisos de funciones y privilegios por defecto...'
    $q = @"
select 'funcion' k, p.oid::regprocedure::text obj, coalesce(p.proacl::text,'NULL') acl from pg_proc p where p.pronamespace='public'::regnamespace
union all select 'default_acl', defaclrole::regrole::text||' '||defaclnamespace::regnamespace::text||' '||defaclobjtype::text, defaclacl::text from pg_default_acl
order by 1,2;
"@
    & psql @conn -At -F ' | ' -c $q | Set-Content -Encoding UTF8 (Join-Path $out '04_permisos_funciones.txt')
    if ($LASTEXITCODE -ne 0) { throw 'psql (permisos) falló' }

    Write-Host '[5/6] Conteos...'
    $conteos = Join-Path $PSScriptRoot 'conteos.sql'
    & psql @conn -At -F ' | ' -f $conteos | Set-Content -Encoding UTF8 (Join-Path $out '05_conteos.txt')
    if ($LASTEXITCODE -ne 0) { throw 'psql (conteos) falló' }

    Write-Host '[6/6] Storage: bucket menu-photos (público)...'
    $dirSt = Join-Path $out '06_storage_menu-photos'
    New-Item -ItemType Directory -Force -Path $dirSt | Out-Null
    $names = & psql @conn -At -c "select name from storage.objects where bucket_id='menu-photos'"
    if ($LASTEXITCODE -ne 0) { throw 'psql (storage) falló' }
    $base = "https://$RefEsperada.supabase.co/storage/v1/object/public/menu-photos/"
    foreach ($n in $names) {
        if ([string]::IsNullOrWhiteSpace($n)) { continue }
        $dest = Join-Path $dirSt ($n -replace '[\\/:*?"<>|]', '_')
        $url = $base + (($n -split '/' | ForEach-Object { [uri]::EscapeDataString($_) }) -join '/')
        Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing
    }
}
finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
}

# 5) Manifiesto con SHA-256
$files = Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -ne 'MANIFEST.json' }
$manifest = [ordered]@{
    creado   = (Get-Date).ToString('s')
    proyecto = $RefEsperada
    pg_dump  = $pgVer
    psql     = (& psql --version)
    archivos = @($files | ForEach-Object { [ordered]@{ ruta = $_.FullName.Substring($out.Length + 1); bytes = $_.Length; sha256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash } })
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 (Join-Path $out 'MANIFEST.json')

# 6) Verificación de legibilidad (no restaura nada)
foreach ($d in '01_proyecto_public-auth-storage.dump', '02_hostal_tablas.dump') {
    & pg_restore --list (Join-Path $out $d) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "pg_restore --list falló para $d (respaldo ilegible)" }
}

# 7) Cifrado opcional (AES-256; la frase se pide en la ventana de GnuPG y no se guarda)
if ($Cifrar) {
    $zip = "$out.zip"
    Compress-Archive -Path $out -DestinationPath $zip -Force
    & $gpgExe --symmetric --cipher-algo AES256 --output "$zip.gpg" $zip
    if ($LASTEXITCODE -ne 0) { throw 'gpg falló' }
    Write-Host "Cifrado: $zip.gpg  (el .zip y la carpeta en claro siguen ahí: elimínelos solo tras comprobar que puede descifrar y restaurar)."
}
Write-Host "Respaldo listo en $out"
