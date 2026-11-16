$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$port = 8743

function Get-ContentType($ext) {
    switch ($ext.ToLower()) {
        '.html'  { 'text/html; charset=utf-8' }
        '.css'   { 'text/css' }
        '.js'    { 'application/javascript' }
        '.json'  { 'application/json' }
        '.png'   { 'image/png' }
        '.jpg'   { 'image/jpeg' }
        '.jpeg'  { 'image/jpeg' }
        '.gif'   { 'image/gif' }
        '.svg'   { 'image/svg+xml' }
        '.ico'   { 'image/x-icon' }
        '.woff'  { 'font/woff' }
        '.woff2' { 'font/woff2' }
        default  { 'application/octet-stream' }
    }
}

$listener = New-Object System.Net.HttpListener
try {
    $listener.Prefixes.Add("http://localhost:$port/")
    $listener.Start()
} catch {
    Write-Host "Не удалось запустить сервер на порту $port — возможно, он уже занят." -ForegroundColor Red
    Write-Host "Нажмите любую клавишу для выхода..."
    [void][System.Console]::ReadKey($true)
    exit
}

Write-Host "Тир-лист запущен: http://localhost:$port/" -ForegroundColor Green
Write-Host "Не закрывайте это окно, пока пользуетесь сайтом." -ForegroundColor Yellow
Write-Host "Чтобы остановить сервер — закройте это окно или нажмите Ctrl+C." -ForegroundColor Yellow

Start-Process "http://localhost:$port/index.html"

try {
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response
        $localPath = [System.Uri]::UnescapeDataString($request.Url.LocalPath.TrimStart('/'))
        if ([string]::IsNullOrWhiteSpace($localPath)) { $localPath = 'index.html' }
        $filePath = Join-Path $root $localPath

        if (Test-Path $filePath -PathType Leaf) {
            $ext = [System.IO.Path]::GetExtension($filePath)
            $bytes = [System.IO.File]::ReadAllBytes($filePath)
            $response.ContentType = Get-ContentType $ext
            $response.ContentLength64 = $bytes.Length
            $response.OutputStream.Write($bytes, 0, $bytes.Length)
        } else {
            $response.StatusCode = 404
            $msg = [System.Text.Encoding]::UTF8.GetBytes('404 Not Found')
            $response.OutputStream.Write($msg, 0, $msg.Length)
        }
        $response.OutputStream.Close()
    }
} finally {
    $listener.Stop()
}
