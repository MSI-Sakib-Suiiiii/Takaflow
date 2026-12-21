/** @type {import('tailwindcss').Config} */
module.exports = {
  // Tailwind scans these files for class names and only ships the ones used.
  // Class names must appear as complete strings (no 'bg-' + color) to be found.
  content: ['./www/**/*.html', './www/js/**/*.js'],
  theme: {
    extend: {
      fontFamily: { sans: ['Nunito', 'ui-rounded', 'system-ui', 'sans-serif'] },
      colors: {
        cream: '#FFF8F6',
        coral: '#FF5E8E',
        mango: '#FF9F43',
        mint: '#2ED573',
        berry: '#3B82F6',
        grape: '#8B5CF6',
        sunny: '#FFC312'
      }
    }
  },
  plugins: []
};
