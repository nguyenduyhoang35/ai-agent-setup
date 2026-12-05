# React Native CLI app (TypeScript)

React Native 0.74 bare-workflow starter with React Navigation, NativeWind, MMKV, Keychain and TanStack Query.

Create it with `ai-agent-setup create --type mobile --framework cli`. The files come from `templates/mobile-cli` in the package.

Status: experimental. The registry does not build or test templates, and the dependency ranges have not been checked against security advisories. Run `npm audit` after creating a project.

## Runtime dependencies

Licenses of runtime and dev dependencies come from the npm registry (`npm view <name>@<range> license`, 05/12/2026).

| Package | Range | License |
|---|---|---|
| @hookform/resolvers | ^3.3.0 | MIT |
| @react-navigation/bottom-tabs | ^6.5.0 | MIT |
| @react-navigation/native | ^6.1.0 | MIT |
| @react-navigation/native-stack | ^6.9.0 | MIT |
| @tanstack/react-query | ^5.0.0 | MIT |
| axios | ^1.6.0 | MIT |
| lucide-react-native | ^0.300.0 | ISC |
| nativewind | ^4.0.0 | MIT |
| react | 18.2.0 | MIT |
| react-hook-form | ^7.50.0 | MIT |
| react-native | 0.74.0 | MIT |
| react-native-config | ^1.5.1 | MIT |
| react-native-fast-image | ^8.6.3 | MIT AND Apache-2.0 |
| react-native-gesture-handler | ^2.16.0 | MIT |
| react-native-keychain | ^8.2.0 | MIT |
| react-native-mmkv | ^2.12.0 | MIT AND BSD-3-Clause |
| react-native-reanimated | ^3.10.0 | MIT |
| react-native-safe-area-context | ^4.10.0 | MIT |
| react-native-screens | ^3.31.0 | MIT |
| react-native-svg | ^15.2.0 | MIT |
| zod | ^3.22.0 | MIT |
| zustand | ^4.5.0 | MIT |

## Template readme (excerpt)

React Native CLI template with TypeScript, NativeWind, and best practices.

### Author

{{AUTHOR_NAME}} <{{AUTHOR_EMAIL}}>

### Tech Stack

- **Framework**: React Native 0.74
- **Language**: TypeScript (strict mode)
- **Navigation**: React Navigation 6
- **Styling**: NativeWind (Tailwind CSS)
- **State**: Zustand + MMKV
- **Server State**: TanStack Query
- **Forms**: React Hook Form + Zod

### Quick Start

```bash
## Install dependencies
npm install

## Install iOS pods
cd ios && pod install && cd ..

## Run on iOS
npm run ios

## Run on Android
npm run android
```

### Project Structure

```
src/
├── screens/                # Screen components
│   ├── HomeScreen.tsx
