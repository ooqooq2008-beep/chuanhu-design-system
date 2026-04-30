@echo off
setlocal

cd /d "%~dp0"

echo ========================================
echo    GitHub Upload Helper
echo ========================================
echo.

REM Check if git is installed
where git >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Git is not installed on this computer.
    echo Please download and install Git first:
    echo   https://git-scm.com/download/win
    echo.
    pause
    exit /b 1
)

REM Show prerequisites
echo Before starting, please make sure:
echo.
echo   1. You have a GitHub account
echo   2. You have created an EMPTY repository on GitHub
echo      ^(no README, no .gitignore, no LICENSE^)
echo   3. You have copied the HTTPS repository URL
echo      Example: https://github.com/yourname/your-repo.git
echo.
echo Press any key when ready...
pause >nul
echo.

REM Ask for repo URL
set /p REPO_URL="Paste your GitHub repository URL: "

if "%REPO_URL%"=="" (
    echo.
    echo [ERROR] URL cannot be empty.
    pause
    exit /b 1
)

REM Confirm
echo.
echo This will upload the current folder to:
echo   %REPO_URL%
echo.
set /p CONFIRM="Confirm? (Y/N): "
if /i not "%CONFIRM%"=="Y" (
    echo Cancelled.
    pause
    exit /b 0
)

echo.
echo ----------------------------------------
echo [1/5] Initializing git repository...
echo ----------------------------------------
git init
if %errorlevel% neq 0 goto :FAIL

echo.
echo ----------------------------------------
echo [2/5] Adding all files...
echo ----------------------------------------
git add .
if %errorlevel% neq 0 goto :FAIL

echo.
echo ----------------------------------------
echo [3/5] Creating initial commit...
echo ----------------------------------------
git commit -m "Initial commit"
if %errorlevel% neq 0 goto :FAIL

echo.
echo ----------------------------------------
echo [4/5] Setting main branch and remote...
echo ----------------------------------------
git branch -M main
git remote remove origin >nul 2>nul
git remote add origin %REPO_URL%
if %errorlevel% neq 0 goto :FAIL

echo.
echo ----------------------------------------
echo [5/5] Pushing to GitHub...
echo (A login window may appear - use your GitHub account or Personal Access Token)
echo ----------------------------------------
git push -u origin main
if %errorlevel% neq 0 goto :FAIL

echo.
echo ========================================
echo    SUCCESS! Upload complete.
echo    Repository: %REPO_URL%
echo ========================================
echo.
pause
exit /b 0

:FAIL
echo.
echo ========================================
echo    UPLOAD FAILED
echo ========================================
echo.
echo Common causes:
echo.
echo   1. The GitHub repository is NOT empty
echo      Solution: Create a new empty repo, or delete the existing files
echo.
echo   2. Authentication failed
echo      GitHub no longer accepts password - use Personal Access Token (PAT)
echo      Create PAT here: https://github.com/settings/tokens
echo      ^(give it "repo" scope^)
echo.
echo   3. No push permission to this repository
echo      Solution: Check the repo URL is yours
echo.
echo   4. Git is not configured with your name/email
echo      Run these in command line first:
echo        git config --global user.name "Your Name"
echo        git config --global user.email "you@example.com"
echo.
pause
exit /b 1
