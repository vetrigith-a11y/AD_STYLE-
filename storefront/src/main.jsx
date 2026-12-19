import { createRoot } from 'react-dom/client'
import './styles/index.css'
import App from './App.jsx'

// No <StrictMode>: in development it mounts components twice, which would start the
// WebGL scenes (3D rack, T-shirt rail, shoe store, Studio) twice.
createRoot(document.getElementById('root')).render(<App />)
